// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./interfaces/IAlvionVault.sol";

interface IERC20 {
    function transfer(address recipient, uint256 amount) external returns (bool);
    function transferFrom(address sender, address recipient, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @dev AlvionPriceVerifier. It reverts unless Alvion's price service signed the report and its price is plausible.
interface IVerifierProxy {
    function verify(bytes calldata payload, bytes calldata parameterPayload) external payable returns (bytes memory);
}

/**
 * @title AlvionPerpVault
 * @notice Up or down trades with up to 1000x leverage against one USDC vault on Ink.
 * @dev The vault is the counterparty of every trade: it pays the winners and keeps what the losers lose.
 *
 *      Every trade opens and closes at a signed price, with no spread. That is only safe if nobody can pick the
 *      price they trade at: with 1000x leverage, knowing a price move of 0.1% in advance doubles a stake. The
 *      signed price reports can be known before they reach this contract, so a trade is locked in first and priced
 *      after: opening or closing fixes a second PRICE_DELAY in the future, and only the report that covers exactly
 *      that second can price it. By then neither the trader nor the engine can change or cancel anything, so it
 *      doesn't matter who brings the report.
 *
 *      What protects the traders:
 *      1. Nobody can trade for them without their signature, or with more than they signed. A contract can't sign, so the
 *         vault asks it what it wants to trade.
 *      2. A trade can't lose more than its stake, and every possible win is set aside when the trade opens.
 *      3. If the engine stops, they can still close: requestClose, then forceClose FORCE_CLOSE_DELAY later.
 *
 *      What protects the vault:
 *      1. A trade can win at most MAX_PROFIT_MULTIPLE times its stake, and the fee is a share of the win.
 *      2. Each market has a largest stake and stops taking trades once traders have won too much there.
 */
contract AlvionPerpVault is IAlvionVault {
    IERC20 public immutable usdc;
    IVerifierProxy public immutable verifier; // Checks the prices. A vault keeps it for good
    address public owner;
    address public sequencer; // The engine that fills signed trades

    uint256 public constant BPS = 10_000;
    uint256 public constant MAX_LEVERAGE = 1000;
    uint256 public constant MIN_MARGIN_USDC = 1e6; // 1 USDC
    uint256 public constant PROFIT_FEE_BPS = 1000; // 10% of what a trade wins. Nothing when it loses
    uint256 public constant MAX_PROFIT_MULTIPLE = 10; // A trade wins at most 10 times its stake
    uint256 public constant LIQUIDATION_LOSS_BPS = 9000; // A trade ends once it has lost 90% of its stake
    /// @notice Seconds from locking a trade in to the second that prices it.
    /// @dev Long enough that nobody knows the price yet: Ink's blocks carry a time up to 1 second in the past, and
    ///      the price of a second can be from up to 1 second before it (MAX_QUOTE_AGE in scripts/prices.mjs).
    uint256 public constant PRICE_DELAY = 4;
    uint256 public constant MAX_DELAY = 60; // Seconds a signed request stays valid
    uint256 public constant MAX_PRICE_AGE = 60; // Seconds a price stays recent enough to end a trade by itself
    uint256 public constant FORCE_CLOSE_DELAY = 5 minutes;

    /// @dev A signed price, in the layout of Chainlink Data Streams' schema V3. Prices have 18 decimals.
    struct Report {
        bytes32 feedId;
        uint32 validFromTimestamp; // The report covers every second from this one...
        uint32 observationsTimestamp; // ...to this one
        uint192 nativeFee;
        uint192 linkFee;
        uint32 expiresAt;
        int192 price;
        int192 bid;
        int192 ask;
    }

    // EIP-712. The name and version must match what the website signs (src/lib/settlement.ts).
    bytes32 public immutable DOMAIN_SEPARATOR;
    bytes32 public constant ORDER_TYPEHASH = keccak256(
        "Order(address trader,string market,bool isLong,uint256 marginUsdc,uint256 leverage,uint256 signedAt,uint256 nonce)"
    );
    bytes32 public constant CLOSE_TYPEHASH = keccak256("ClosePosition(address trader,uint256 positionId,uint256 signedAt)");

    /// @notice A trade, as its trader signed it.
    struct Order {
        address trader;
        string market;
        bool isLong;
        uint256 marginUsdc; // The stake
        uint256 leverage;
        uint256 signedAt; // Unix time. The trade can be placed until MAX_DELAY after it
        uint256 nonce; // Makes two otherwise equal orders different
    }

    /// @notice A trader's request to close one of their trades.
    struct Close {
        address trader;
        uint256 positionId;
        uint256 signedAt;
    }

    // The vault's money, which only the owner deposits
    uint256 public totalVaultLiquidityUsdc;
    uint256 public totalVaultShares;
    mapping(address => uint256) public lpShares;
    /// @notice The open trades' largest possible wins. The vault never holds less than this.
    uint256 public totalReservedUsdc;
    /// @notice The open trades' stakes. They belong to the traders until their trades close.
    uint256 public totalLockedMarginUsdc;

    uint256 public nextPositionId = 1;
    mapping(uint256 => Position) public positions;
    mapping(bytes32 => Market) public markets;
    mapping(bytes32 => bool) public usedOrders; // Order hashes. Each signed order opens one trade at most
    mapping(address => uint256[]) private _openPositionIds;
    mapping(uint256 => uint256) private _openPositionIndex; // Position id => index in _openPositionIds

    uint256 private _status = 1;

    modifier nonReentrant() {
        if (_status != 1) revert Reentrancy();
        _status = 2;
        _;
        _status = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    modifier onlySequencer() {
        if (msg.sender != sequencer && msg.sender != owner) revert OnlySequencer();
        _;
    }

    /// @dev Runs after every function that moves money.
    modifier verifySolvency() {
        _;
        (bool isSolvent,,) = checkSolvencyInvariant();
        if (!isSolvent) revert SolvencyInvariantViolated();
    }

    constructor(address _usdc, address _verifier, address _sequencer) {
        if (_usdc == address(0) || _verifier == address(0)) revert ZeroAddress();
        usdc = IERC20(_usdc);
        verifier = IVerifierProxy(_verifier);
        owner = msg.sender;
        sequencer = _sequencer != address(0) ? _sequencer : msg.sender;

        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("Alvion Perpetuals")),
                keccak256(bytes("4")),
                block.chainid,
                address(this)
            )
        );
    }

    // ==========================================
    // OWNER
    // ==========================================

    /**
     * @notice Adds a market with the feed that prices it, or changes its limits.
     * @dev Nothing on-chain says which coin a feed is for: scripts/deploy_ink.mjs sets that. A market keeps its
     *      feed for good, because open trades must close at the prices they opened with.
     */
    function configureMarket(
        bytes32 symbol,
        bytes32 feedId,
        uint256 maxLeverage,
        uint256 maxMarginUsdc,
        uint256 maxNetPayoutUsdc,
        bool isActive
    ) external onlyOwner {
        if (maxLeverage < 1 || maxLeverage > MAX_LEVERAGE) revert InvalidLeverage();
        if (maxMarginUsdc < MIN_MARGIN_USDC || maxMarginUsdc > type(uint128).max) revert InvalidLimit();
        if (maxNetPayoutUsdc > type(uint128).max) revert InvalidLimit();

        Market storage m = markets[symbol];
        if (m.maxLeverage == 0) {
            if (bytes2(feedId) != 0x0003) revert UnsupportedFeed(); // Other schemas hold other fields
            m.feedId = feedId;
        } else if (m.feedId != feedId) {
            revert PriceFeedFixed();
        }
        m.maxLeverage = maxLeverage;
        m.maxMarginUsdc = maxMarginUsdc;
        m.maxNetPayoutUsdc = maxNetPayoutUsdc;
        m.isActive = isActive;

        emit MarketConfigured(symbol, feedId, maxLeverage, maxMarginUsdc, maxNetPayoutUsdc, isActive);
    }

    function setSequencer(address _sequencer) external onlyOwner {
        if (_sequencer == address(0)) revert ZeroAddress();
        sequencer = _sequencer;
        emit SequencerChanged(_sequencer);
    }

    function transferOwnership(address _newOwner) external onlyOwner {
        if (_newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, _newOwner);
        owner = _newOwner;
    }

    /// @notice Only the owner funds the vault. Shares stay withdrawable by their holder if ownership moves.
    function depositLiquidity(uint256 usdcAmount) external onlyOwner nonReentrant verifySolvency returns (uint256 sharesMinted) {
        _pullUsdc(msg.sender, usdcAmount);

        if (totalVaultShares == 0 || totalVaultLiquidityUsdc == 0) {
            sharesMinted = usdcAmount;
        } else {
            sharesMinted = (usdcAmount * totalVaultShares) / totalVaultLiquidityUsdc;
        }
        if (sharesMinted == 0) revert DepositTooSmall();

        totalVaultShares += sharesMinted;
        totalVaultLiquidityUsdc += usdcAmount;
        lpShares[msg.sender] += sharesMinted;

        emit LiquidityAdded(msg.sender, usdcAmount, sharesMinted);
    }

    /// @notice Takes money out of the vault, but never what is set aside for open trades.
    function withdrawLiquidity(uint256 shares) external nonReentrant verifySolvency returns (uint256 usdcAmount) {
        if (shares == 0 || shares > lpShares[msg.sender]) revert InvalidShares();

        usdcAmount = (shares * totalVaultLiquidityUsdc) / totalVaultShares;
        if (totalVaultLiquidityUsdc - usdcAmount < totalReservedUsdc) revert LiquidityInUse();
        lpShares[msg.sender] -= shares;
        totalVaultShares -= shares;
        totalVaultLiquidityUsdc -= usdcAmount;

        _sendUsdc(msg.sender, usdcAmount);
        emit LiquidityRemoved(msg.sender, shares, usdcAmount);
    }

    // ==========================================
    // TRADING
    // ==========================================

    /// @notice Places a signed trade and takes its stake. setEntryPrice gives it its price a few seconds later.
    function openPosition(Order calldata order, bytes calldata signature)
        external
        onlySequencer
        nonReentrant
        verifySolvency
        returns (uint256 positionId)
    {
        _checkTiming(order.signedAt);
        bytes32 orderHash = hashOrder(order);
        if (usedOrders[orderHash]) revert OrderAlreadyUsed();
        usedOrders[orderHash] = true;
        _verifySignature(orderHash, order.trader, signature);

        bytes32 market = bytes32(bytes(order.market));
        positionId = _openPosition(
            order.trader, Terms(market, order.isLong, order.marginUsdc, order.leverage, MAX_PROFIT_MULTIPLE)
        );
    }

    /// @notice Places the next trade of a contract that trades with its own money. The contract itself says which.
    /// @dev Only the engine, as with signed trades: it places none while Ink's clock is behind. Then the price of "in four
    ///      seconds" may be known already, and whoever controls the contract could wait for a good one.
    function openPositionOf(address trader)
        external
        onlySequencer
        nonReentrant
        verifySolvency
        returns (uint256 positionId)
    {
        positionId = _openPosition(trader, IContractTrader(trader).nextTrade(nextPositionId));
    }

    /// @inheritdoc IAlvionVault
    function setEntryPrice(uint256 positionId, bytes calldata signedReport) external nonReentrant {
        Position storage pos = _openTrade(positionId);
        if (pos.entryPrice != 0) revert AlreadyPriced();
        uint256 price = _readReportFor(pos.market, signedReport, pos.entryTime);
        pos.entryPrice = price;
        emit PositionPriced(positionId, pos.trader, price);
    }

    /// @inheritdoc IAlvionVault
    function requestClose(uint256 positionId) external nonReentrant {
        Position storage pos = _openTrade(positionId);
        if (msg.sender != pos.trader) revert Unauthorized();
        _requestClose(pos);
    }

    /// @notice The same with the trader's signature instead of a transaction from them. Anyone may send it.
    function requestCloseFor(Close calldata close, bytes calldata signature) external nonReentrant {
        _checkTiming(close.signedAt);
        Position storage pos = _openTrade(close.positionId);
        if (pos.trader != close.trader) revert Unauthorized();
        _verifySignature(hashClose(close), close.trader, signature);
        _requestClose(pos);
    }

    /// @inheritdoc IAlvionVault
    function settleClose(uint256 positionId, bytes calldata signedReport)
        external
        nonReentrant
        verifySolvency
        returns (int256 pnlUsdc)
    {
        Position storage pos = _pricedTrade(positionId);
        if (pos.exitTime == 0) revert CloseNotRequested();
        uint256 price = _readReportFor(pos.market, signedReport, pos.exitTime);
        pnlUsdc = _closePosition(pos, price);
    }

    /// @inheritdoc IAlvionVault
    function takeMaxProfit(uint256 positionId, bytes calldata signedReport)
        external
        nonReentrant
        verifySolvency
        returns (int256 pnlUsdc)
    {
        Position storage pos = _pricedTrade(positionId);
        uint256 price = _readReportDuring(pos, signedReport);
        if (_rawPnl(pos, price) < int256(pos.marginUsdc * pos.profitMultiple)) revert MaxProfitNotReached();

        pnlUsdc = _closePosition(pos, price);
    }

    /// @inheritdoc IAlvionVault
    function liquidatePosition(uint256 positionId, bytes calldata signedReport) external nonReentrant verifySolvency {
        Position storage pos = _pricedTrade(positionId);
        uint256 price = _readReportDuring(pos, signedReport);
        int256 margin = int256(pos.marginUsdc);
        int256 left = margin + _rawPnl(pos, price);
        if (left * int256(BPS) > margin * int256(BPS - LIQUIDATION_LOSS_BPS)) revert PositionHealthy();

        _releasePosition(pos);
        // The trader loses the whole stake. What the price left of it pays whoever ended the trade.
        uint256 reward = left > 0 ? uint256(left) : 0;
        totalVaultLiquidityUsdc += pos.marginUsdc - reward;
        markets[pos.market].netPayoutUsdc -= margin;
        if (reward > 0) _sendUsdc(msg.sender, reward);

        emit PositionLiquidated(positionId, pos.trader, msg.sender, price);
    }

    /// @inheritdoc IAlvionVault
    /// @dev Traders can't get the signed reports themselves, so this uses the newest price that the vault had
    ///      when they asked. While the engine runs it settles the trade long before, at the price of its second.
    function forceClose(uint256 positionId) external nonReentrant verifySolvency returns (int256 pnlUsdc) {
        Position storage pos = _openTrade(positionId);
        if (msg.sender != pos.trader) revert Unauthorized();
        if (pos.exitTime == 0) revert CloseNotRequested();
        if (block.timestamp < pos.exitTime + FORCE_CLOSE_DELAY) revert TooEarly();

        pnlUsdc = _closePosition(pos, pos.fallbackPrice);
    }

    /// @inheritdoc IAlvionVault
    /// @dev Only the engine: otherwise a trader could show the vault the best price of the last minutes, and then ask
    ///      to close with that as the price that forceClose uses.
    function updatePrice(bytes32 market, bytes calldata signedReport) external onlySequencer nonReentrant {
        (,, uint256 to) = _readReport(market, signedReport);
        _checkAge(to);
    }

    // ==========================================
    // INSIDE
    // ==========================================

    function _openPosition(address trader, Terms memory t) internal returns (uint256 positionId) {
        Market storage m = markets[t.market];
        if (m.maxLeverage == 0) revert UnknownMarket();
        if (!m.isActive) revert MarketInactive();
        if (t.leverage < 1 || t.leverage > m.maxLeverage) revert InvalidLeverage();
        if (t.marginUsdc < MIN_MARGIN_USDC || t.marginUsdc > m.maxMarginUsdc) revert InvalidMargin();
        if (t.profitMultiple < 1 || t.profitMultiple > MAX_PROFIT_MULTIPLE) revert InvalidProfitMultiple();
        if (m.netPayoutUsdc >= int256(m.maxNetPayoutUsdc)) revert PayoutLimitReached();

        // Set aside the largest win now, so that every winner can always be paid in full
        uint256 reserve = maxPayout(t.marginUsdc, t.profitMultiple);
        if (totalReservedUsdc + reserve > totalVaultLiquidityUsdc) revert VaultFull();
        totalReservedUsdc += reserve;
        totalLockedMarginUsdc += t.marginUsdc;

        uint256 sizeUsd = t.marginUsdc * t.leverage;
        uint256 entryTime = _nextPriceTime(t.market);
        positionId = nextPositionId++;
        positions[positionId] = Position({
            id: positionId,
            trader: trader,
            isLong: t.isLong,
            isOpen: true,
            leverage: uint16(t.leverage), // At most MAX_LEVERAGE
            entryTime: uint64(entryTime),
            market: t.market,
            marginUsdc: t.marginUsdc,
            sizeUsd: sizeUsd,
            entryPrice: 0, // Nobody can know it yet
            exitTime: 0,
            fallbackPrice: 0,
            profitMultiple: uint8(t.profitMultiple) // At most MAX_PROFIT_MULTIPLE
        });
        _openPositionIndex[positionId] = _openPositionIds[trader].length;
        _openPositionIds[trader].push(positionId);

        _pullUsdc(trader, t.marginUsdc);
        emit PositionOpened(positionId, trader, t.market, t.isLong, t.marginUsdc, t.leverage, sizeUsd, entryTime);
    }

    function _requestClose(Position storage pos) internal {
        if (pos.exitTime != 0) return; // The first request counts
        pos.exitTime = uint64(_nextPriceTime(pos.market));
        // Fixed now, so that nobody can wait for a better one. A trade without an opening price gets its stake back
        if (pos.entryPrice != 0) pos.fallbackPrice = markets[pos.market].lastPrice;
        emit CloseRequested(pos.id, pos.trader, pos.exitTime);
    }

    /// @dev The second whose price a trade gets that is locked in now. If Ink's clock ever falls behind, the newest
    ///      report this vault has seen still shows the time, and prices up to there may be known already.
    function _nextPriceTime(bytes32 market) internal view returns (uint256) {
        uint256 lastPriceAt = markets[market].lastPriceAt;
        return (block.timestamp > lastPriceAt ? block.timestamp : lastPriceAt) + PRICE_DELAY;
    }

    function _openTrade(uint256 positionId) internal view returns (Position storage pos) {
        pos = positions[positionId];
        if (!pos.isOpen) revert PositionNotOpen();
    }

    function _pricedTrade(uint256 positionId) internal view returns (Position storage pos) {
        pos = _openTrade(positionId);
        if (pos.entryPrice == 0) revert NotPricedYet();
    }

    /// @dev Has a report checked and remembers its price if it is the newest.
    function _readReport(bytes32 market, bytes calldata signedReport)
        internal
        returns (uint256 price, uint256 from, uint256 to)
    {
        Market storage m = markets[market];
        if (m.maxLeverage == 0) revert UnknownMarket();
        Report memory report = abi.decode(verifier.verify(signedReport, ""), (Report));
        if (report.feedId != m.feedId) revert WrongReport();
        // Less than one of our units, or absurdly much, is not a price
        if (report.price < 1e12 || report.price > int192(uint192(type(uint128).max))) revert OraclePriceUnavailable();
        price = uint256(int256(report.price)) / 1e12;
        from = report.validFromTimestamp;
        to = report.observationsTimestamp;
        if (to > m.lastPriceAt) {
            m.lastPrice = uint128(price);
            m.lastPriceAt = uint64(to);
        }
    }

    /// @dev Each second belongs to one report, so nobody can choose between prices here.
    function _readReportFor(bytes32 market, bytes calldata signedReport, uint256 time)
        internal
        returns (uint256 price)
    {
        uint256 from;
        uint256 to;
        (price, from, to) = _readReport(market, signedReport);
        if (time < from || time > to) revert WrongReport();
    }

    /// @dev A recent price from after the trade opened and before the second it closes at.
    function _readReportDuring(Position storage pos, bytes calldata signedReport) internal returns (uint256 price) {
        uint256 from;
        uint256 to;
        (price, from, to) = _readReport(pos.market, signedReport);
        if (from <= pos.entryTime || (pos.exitTime != 0 && to >= pos.exitTime)) revert WrongReport();
        _checkAge(to);
    }

    function _checkAge(uint256 to) internal view {
        if (to + MAX_PRICE_AGE < block.timestamp) revert WrongReport();
    }

    /// @dev Pays the stake back with the win after the fee, or what is left of it after the loss.
    function _closePosition(Position storage pos, uint256 price) internal returns (int256 pnlUsdc) {
        _releasePosition(pos);
        uint256 margin = pos.marginUsdc;
        int256 rawPnl = _rawPnl(pos, price);

        uint256 payout;
        if (rawPnl > 0) {
            uint256 profit = _min(uint256(rawPnl), margin * pos.profitMultiple);
            uint256 win = profit - (profit * PROFIT_FEE_BPS) / BPS;
            totalVaultLiquidityUsdc -= win; // Always there: it was set aside when the trade opened
            pnlUsdc = int256(win);
            payout = margin + win;
        } else {
            uint256 loss = _min(uint256(-rawPnl), margin);
            totalVaultLiquidityUsdc += loss;
            pnlUsdc = -int256(loss);
            payout = margin - loss;
        }
        markets[pos.market].netPayoutUsdc += pnlUsdc;
        if (payout > 0) _sendUsdc(pos.trader, payout);

        emit PositionClosed(pos.id, pos.trader, pnlUsdc, price);
    }

    /// @dev Marks a trade closed and undoes exactly what _openPosition set aside.
    function _releasePosition(Position storage pos) internal {
        pos.isOpen = false;
        totalLockedMarginUsdc -= pos.marginUsdc;
        totalReservedUsdc -= maxPayout(pos.marginUsdc, pos.profitMultiple);

        // Remove it from the trader's open list by moving the last entry into its place
        uint256[] storage ids = _openPositionIds[pos.trader];
        uint256 index = _openPositionIndex[pos.id];
        uint256 lastId = ids[ids.length - 1];
        ids[index] = lastId;
        _openPositionIndex[lastId] = index;
        ids.pop();
        delete _openPositionIndex[pos.id];
    }

    function _checkTiming(uint256 signedAt) internal view {
        if (signedAt > block.timestamp + MAX_DELAY) revert TooEarly();
        if (block.timestamp > signedAt + MAX_DELAY) revert RequestExpired();
    }

    function _verifySignature(bytes32 hash, address signer, bytes calldata signature) internal pure {
        if (signature.length != 65) revert InvalidSignature();
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if (v < 27) v += 27;
        // A second valid form of the same signature is harmless: orders are tracked by hash, not by signature
        address recovered = ecrecover(hash, v, r, s);
        if (recovered == address(0) || recovered != signer) revert InvalidSignature();
    }

    function _pullUsdc(address from, uint256 amount) internal {
        if (!usdc.transferFrom(from, address(this), amount)) revert UsdcTransferFailed();
    }

    function _sendUsdc(address to, uint256 amount) internal {
        if (!usdc.transfer(to, amount)) revert UsdcTransferFailed();
    }

    /// @dev Profit or loss at this price, before the stake's limits and the fee. None if a price is missing, which can
    ///      only happen without the engine: then the trader gets the stake back.
    function _rawPnl(Position storage pos, uint256 price) internal view returns (int256) {
        if (pos.entryPrice == 0 || price == 0) return 0;
        int256 diff = int256(price) - int256(pos.entryPrice);
        int256 pnl = (diff * int256(pos.sizeUsd)) / int256(pos.entryPrice);
        return pos.isLong ? pnl : -pnl;
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    // ==========================================
    // VIEWS
    // ==========================================

    /// @inheritdoc IAlvionVault
    function maxPayout(uint256 marginUsdc, uint256 profitMultiple) public pure returns (uint256) {
        uint256 profit = marginUsdc * profitMultiple;
        return profit - (profit * PROFIT_FEE_BPS) / BPS;
    }

    function isOpen(uint256 positionId) external view returns (bool) {
        return positions[positionId].isOpen;
    }

    function hashOrder(Order calldata order) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                ORDER_TYPEHASH,
                order.trader,
                keccak256(bytes(order.market)),
                order.isLong,
                order.marginUsdc,
                order.leverage,
                order.signedAt,
                order.nonce
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
    }

    function hashClose(Close calldata close) public view returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(CLOSE_TYPEHASH, close.trader, close.positionId, close.signedAt));
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
    }

    function getOpenPositions(address trader) external view returns (Position[] memory open) {
        uint256[] storage ids = _openPositionIds[trader];
        open = new Position[](ids.length);
        for (uint256 i = 0; i < ids.length; i++) {
            open[i] = positions[ids[i]];
        }
    }

    /// @notice The vault holds every open stake plus its own money, and its own money covers every possible win.
    function checkSolvencyInvariant()
        public
        view
        returns (bool isSolvent, uint256 totalAssets, uint256 totalLiabilities)
    {
        totalAssets = usdc.balanceOf(address(this));
        totalLiabilities = totalVaultLiquidityUsdc + totalLockedMarginUsdc;
        isSolvent = totalAssets >= totalLiabilities && totalVaultLiquidityUsdc >= totalReservedUsdc;
    }
}
