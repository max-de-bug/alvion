// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./interfaces/IAlvionCoin.sol";
import "./interfaces/IAlvionVault.sol";

interface IUsdc {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    /// @dev EIP-3009: a payment by signature that only the one who is paid can carry out.
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

interface ILaunchpad {
    function feeReceiver() external view returns (address);
}

/**
 * @title AlvionCoin
 * @notice A coin of the launchpad. It is an ERC-20, its own exchange, and it can trade on Alvion.
 * @dev AlvionLaunchpad deploys this once, and every coin is a small proxy to it. Nobody can mint, pause or change a coin.
 *
 *      The exchange. All coins start in the pool. It prices them as if it also held VIRTUAL_USDC (usdc * coins never
 *      falls), so they cost something from the start and every coin can always be sold: whoever sells the last one gets
 *      the last real USDC.
 *
 *      The fee. Every purchase and sale costs feeBps, which the creator chose at the launch. Nobody can change it.
 *
 *      The trade. TRADE_SHARE_BPS of the fee goes to the coin's pot. The pot is the stake of the coin's next trade in the
 *      vault, always the same kind (Pairing), one at a time. What comes back up to the stake refills the pot.
 *      What a trade wins on top buys coins from the pool and burns them. The money in the pool is never staked, so no
 *      trade can make the coins worth less.
 *
 *      A buyback raises the price. So that nobody can buy just before one and sell right after it, it is spread over
 *      BUYBACK_TIME, and the part that is due always happens before a purchase or sale.
 *
 *      The only contracts this calls are USDC, the vault and the launchpad.
 */
contract AlvionCoin is IAlvionCoin, IContractTrader {
    IUsdc public immutable usdc;
    IAlvionVault public immutable vault;
    ILaunchpad public immutable launchpad;

    uint8 public constant decimals = 18;
    uint256 public constant SUPPLY = 1_000_000_000e18;
    uint256 public constant VIRTUAL_USDC = 5_000e6; // All coins together are worth this at the start
    uint256 public constant MIN_BUY_USDC = 1e6;

    // How the fee is split. What is left of it is Alvion's: 20%
    uint256 public constant BPS = 10_000;
    uint256 public constant TRADE_SHARE_BPS = 5_000; // To the pot. Without a trade, to buy coins back
    uint256 public constant CREATOR_SHARE_BPS = 3_000;
    uint256 public constant MIN_PAYMENT_USDC = 1e6; // The creator and Alvion are paid once they are owed this much

    uint256 public constant MIN_STAKE_USDC = 5e6;
    uint256 public constant MAX_TRADE_TIME = 1 days; // Then anyone may end the trade
    uint256 public constant MAX_POT_TIME = 7 days; // If no trade can start for this long, the pot buys coins back instead
    uint256 public constant BUYBACK_TIME = 1 hours;

    bytes32 public constant SELL_TYPEHASH =
        keccak256("Sell(address seller,uint256 coins,uint256 minUsdc,uint256 validBefore,uint256 nonce)");

    string public name;
    string public symbol;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf; // What this contract holds is the pool
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(bytes32 => bool) public usedSells;

    address public creator;
    uint64 public launchedAt;
    uint16 public feeBps; // Of every purchase and sale
    Pairing public pairing;

    // This contract's USDC: poolUsdc - VIRTUAL_USDC + potUsdc + buybackUsdc + creatorDue + alvionDue
    uint256 public poolUsdc;
    uint256 public potUsdc;
    uint256 public buybackUsdc;
    uint256 public creatorDue;
    uint256 public alvionDue;

    uint64 public buybackAt; // buybackUsdc is spread over BUYBACK_TIME from here
    uint64 public potReadyAt; // Since when the pot has been enough for a trade. 0 if it isn't
    uint64 public tradeStartedAt;
    bool public endRequested;
    bool private _busy; // See nonReentrant
    uint256 public positionId; // The open trade. 0 if none
    uint256 public stakeUsdc; // Its stake

    uint256 public volumeUsdc;
    uint256 public boughtBackUsdc;
    uint256 public creatorPaid;

    /// @dev One slot each, so that the website can draw the chart from the chain alone. See _record and _collect.
    uint256[] private _swaps;
    uint256[] private _trades;

    /// @dev For every function that moves this contract's USDC. Nothing that this calls runs anybody else's code today, but
    ///      Circle can change USDC.
    modifier nonReentrant() {
        if (_busy) revert Reentrancy();
        _busy = true;
        _;
        _busy = false;
    }

    constructor(address _usdc, address _vault) {
        usdc = IUsdc(_usdc);
        vault = IAlvionVault(_vault);
        launchpad = ILaunchpad(msg.sender);
    }

    /// @dev The launchpad has checked everything, and has already sent the USDC.
    function launch(
        string calldata _name,
        string calldata _symbol,
        address _creator,
        uint16 _feeBps,
        Pairing calldata _pairing,
        uint256 stake,
        uint256 firstBuy
    ) external nonReentrant {
        if (msg.sender != address(launchpad)) revert OnlyLaunchpad();
        name = _name;
        symbol = _symbol;
        creator = _creator;
        launchedAt = uint64(block.timestamp);
        feeBps = _feeBps;
        pairing = _pairing;

        totalSupply = SUPPLY;
        balanceOf[address(this)] = SUPPLY;
        poolUsdc = VIRTUAL_USDC;
        emit Transfer(address(0), address(this), SUPPLY);

        _addToPot(stake);
        if (firstBuy > 0) _buy(_creator, firstBuy, 0);
    }

    // ==========================================
    // BUYING AND SELLING
    // ==========================================

    function buy(uint256 usdcIn, uint256 minCoins) external nonReentrant returns (uint256 coins) {
        _sync(); // Before the money arrives: _collect takes what it finds here as the payout of a trade
        if (!usdc.transferFrom(msg.sender, address(this), usdcIn)) revert CoinPaymentFailed();
        coins = _buy(msg.sender, usdcIn, minCoins);
    }

    /// @notice The same for someone who only signed. Their one signature is the payment itself (EIP-3009), and its nonce
    ///         holds the rest of the order, so nobody can change it.
    function buyFor(
        address buyer,
        uint256 usdcIn,
        uint256 minCoins,
        uint256 validBefore,
        uint256 salt,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant returns (uint256 coins) {
        _sync();
        bytes32 nonce = keccak256(abi.encode(minCoins, salt));
        usdc.receiveWithAuthorization(buyer, address(this), usdcIn, 0, validBefore, nonce, v, r, s);
        coins = _buy(buyer, usdcIn, minCoins);
    }

    function sell(uint256 coins, uint256 minUsdc) external nonReentrant returns (uint256 usdcOut) {
        usdcOut = _sell(msg.sender, coins, minUsdc);
    }

    /// @notice The same for someone who only signed.
    function sellFor(
        address seller,
        uint256 coins,
        uint256 minUsdc,
        uint256 validBefore,
        uint256 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant returns (uint256 usdcOut) {
        if (block.timestamp >= validBefore) revert SellExpired();
        bytes32 hash = hashSell(seller, coins, minUsdc, validBefore, nonce);
        if (usedSells[hash]) revert SellAlreadyUsed();
        usedSells[hash] = true;
        address signer = ecrecover(hash, v, r, s);
        if (signer == address(0) || signer != seller) revert InvalidSellSignature();
        usdcOut = _sell(seller, coins, minUsdc);
    }

    // ==========================================
    // THE COIN'S OWN TRADE
    // ==========================================

    /// @inheritdoc IContractTrader
    /// @dev Only from vault.openPositionOf, which only the engine can call. See there why.
    function nextTrade(uint256 id) external nonReentrant returns (IAlvionVault.Terms memory) {
        if (msg.sender != address(vault)) revert OnlyVault();
        _sync();
        uint256 stake = _nextStake();
        if (stake == 0) revert NoTradeNow();

        potUsdc -= stake;
        potReadyAt = 0;
        positionId = id;
        stakeUsdc = stake;
        tradeStartedAt = uint64(block.timestamp);
        endRequested = false;
        usdc.approve(address(vault), stake); // Never more than this one stake
        emit TradeStarted(id, stake);

        (,, uint256 maxLeverage,,,,,) = vault.markets(pairing.market);
        uint256 leverage = pairing.leverage < maxLeverage ? pairing.leverage : maxLeverage; // It may have been lowered
        return IAlvionVault.Terms(pairing.market, pairing.isLong, stake, leverage, pairing.profitMultiple);
    }

    /// @notice Does whatever is due: books a trade that has ended, buys coins back, pays the creator. Anyone may call this.
    function settle() external nonReentrant {
        _sync();
        _payFees();
    }

    /// @notice Asks the vault to close a trade that has been open for MAX_TRADE_TIME. Anyone may call this.
    function endTrade() external {
        if (positionId == 0) revert NoTradeNow();
        if (block.timestamp < tradeStartedAt + MAX_TRADE_TIME) revert TradeNotOver();
        endRequested = true;
        vault.requestClose(positionId);
    }

    /// @notice If the engine has stopped: closes a trade that was asked to end. The vault checks that it waited long enough.
    function forceEndTrade() external nonReentrant {
        vault.forceClose(positionId);
        _sync();
    }

    // ==========================================
    // ERC-20
    // ==========================================

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed < amount) revert AllowanceTooLow();
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        _transfer(from, to, amount);
        return true;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    // ==========================================
    // INSIDE
    // ==========================================

    function _buy(address buyer, uint256 usdcIn, uint256 minCoins) internal returns (uint256 coins) {
        if (usdcIn < MIN_BUY_USDC) revert BuyTooSmall();
        uint256 fee = _takeFee(usdcIn);
        coins = _coinsFor(usdcIn - fee, poolUsdc, balanceOf[address(this)]);
        if (coins < minCoins) revert PriceMoved();

        poolUsdc += usdcIn - fee;
        _move(address(this), buyer, coins);
        _record(true, buyer, usdcIn);
        emit Bought(buyer, usdcIn, coins);
        _payFees();
    }

    function _sell(address seller, uint256 coins, uint256 minUsdc) internal returns (uint256 usdcOut) {
        _sync();
        uint256 gross = _usdcFor(coins, poolUsdc, balanceOf[address(this)]);
        if (gross == 0) revert NothingToSell();
        _move(seller, address(this), coins);
        poolUsdc -= gross;
        usdcOut = gross - _takeFee(gross);
        if (usdcOut < minUsdc) revert PriceMoved();

        _record(false, seller, gross);
        if (!usdc.transfer(seller, usdcOut)) revert CoinPaymentFailed();
        emit Sold(seller, coins, usdcOut);
        _payFees();
    }

    /// @dev Both round down, so usdc * coins never falls and the pool can always buy every coin back.
    function _coinsFor(uint256 usdcIn, uint256 poolUsdc_, uint256 poolCoins) internal pure returns (uint256) {
        return (poolCoins * usdcIn) / (poolUsdc_ + usdcIn);
    }

    function _usdcFor(uint256 coins, uint256 poolUsdc_, uint256 poolCoins) internal pure returns (uint256) {
        return (poolUsdc_ * coins) / (poolCoins + coins);
    }

    function _feeOn(uint256 amount) internal view returns (uint256) {
        return (amount * feeBps) / BPS;
    }

    function _takeFee(uint256 amount) internal returns (uint256 fee) {
        fee = _feeOn(amount);
        uint256 forTrade = (fee * TRADE_SHARE_BPS) / BPS;
        uint256 forCreator = (fee * CREATOR_SHARE_BPS) / BPS;
        if (pairing.leverage == 0) _addToBuyback(forTrade);
        else _addToPot(forTrade);
        creatorDue += forCreator;
        alvionDue += fee - forTrade - forCreator;
        volumeUsdc += amount;
    }

    /// @dev If USDC refuses to pay one of them, they stay owed it and everyone else can still buy and sell.
    function _payFees() internal {
        uint256 amount = creatorDue;
        if (amount >= MIN_PAYMENT_USDC && _tryToPay(creator, amount)) {
            creatorDue = 0;
            creatorPaid += amount;
        }
        amount = alvionDue;
        if (amount >= MIN_PAYMENT_USDC && _tryToPay(launchpad.feeReceiver(), amount)) alvionDue = 0;
    }

    function _tryToPay(address to, uint256 amount) internal returns (bool) {
        try usdc.transfer(to, amount) returns (bool ok) {
            return ok;
        } catch {
            return false;
        }
    }

    /// @dev Brings the coin up to date. Must run before USDC arrives and before the pool's price is used.
    function _sync() internal {
        _buyBack();
        if (positionId != 0) {
            if (!vault.isOpen(positionId)) _collect();
        } else if (_potWaitedTooLong()) {
            _addToBuyback(potUsdc);
            potUsdc = 0;
            potReadyAt = 0;
        }
    }

    function _buyBack() internal {
        (uint256 usdcIn, uint256 coins) = _dueBuyback();
        if (usdcIn == 0) return;
        buybackUsdc -= usdcIn;
        buybackAt = uint64(block.timestamp);
        boughtBackUsdc += usdcIn;
        poolUsdc += usdcIn;
        balanceOf[address(this)] -= coins;
        totalSupply -= coins;
        emit Transfer(address(this), address(0), coins);
        emit BoughtBack(usdcIn, coins);
    }

    /// @dev Whatever USDC is here beyond what is accounted for came from the trade.
    function _collect() internal {
        uint256 accounted = poolUsdc - VIRTUAL_USDC + potUsdc + buybackUsdc + creatorDue + alvionDue;
        uint256 payout = usdc.balanceOf(address(this)) - accounted;
        uint256 back = payout < stakeUsdc ? payout : stakeUsdc;
        // Position id | stake | payout | time
        _trades.push((positionId << 168) | (stakeUsdc << 104) | (payout << 40) | block.timestamp);
        emit TradeEnded(positionId, stakeUsdc, payout);

        positionId = 0;
        stakeUsdc = 0;
        potReadyAt = 0;
        _addToPot(back);
        _addToBuyback(payout - back);
    }

    function _addToPot(uint256 amount) internal {
        potUsdc += amount;
        if (potReadyAt == 0 && potUsdc >= MIN_STAKE_USDC) potReadyAt = uint64(block.timestamp);
    }

    /// @dev Everything that was due before has just been spent, so the rest and the new amount start over together.
    function _addToBuyback(uint256 amount) internal {
        if (amount == 0) return;
        buybackAt = uint64(block.timestamp);
        buybackUsdc += amount;
    }

    /// @dev Time 40 bits | purchase? 8 | USDC 64 | all coins' value after it 96 | the end of the trader's address 48
    function _record(bool isBuy, address who, uint256 amount) internal {
        uint256 value = (poolUsdc * SUPPLY) / balanceOf[address(this)];
        _swaps.push(
            (block.timestamp << 216) | (uint256(isBuy ? 1 : 0) << 208) | (amount << 144) | (value << 48)
                | uint48(uint160(who))
        );
    }

    /// @dev Coins sent to this contract would be lost in the pool.
    function _transfer(address from, address to, uint256 amount) internal {
        if (to == address(0) || to == address(this)) revert InvalidRecipient();
        _move(from, to, amount);
    }

    function _move(address from, address to, uint256 amount) internal {
        if (balanceOf[from] < amount) revert BalanceTooLow();
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }

    // ==========================================
    // VIEWS
    // ==========================================

    /// @dev The part of the buyback that is due now, and the coins it gets.
    function _dueBuyback() internal view returns (uint256 usdcIn, uint256 coins) {
        uint256 elapsed = block.timestamp - buybackAt;
        usdcIn = elapsed >= BUYBACK_TIME ? buybackUsdc : (buybackUsdc * elapsed) / BUYBACK_TIME;
        coins = _coinsFor(usdcIn, poolUsdc, balanceOf[address(this)]);
    }

    function _potWaitedTooLong() internal view returns (bool) {
        return potReadyAt != 0 && block.timestamp >= potReadyAt + MAX_POT_TIME;
    }

    /// @dev The stake of a trade that could start now, or 0. People come first: coins' trades leave half of the vault's
    ///      money free for them.
    function _nextStake() internal view returns (uint256 stake) {
        if (pairing.leverage == 0 || positionId != 0) return 0;
        (bool isActive,,, uint256 maxStake, uint256 maxNetPayout, int256 netPayout,,) = vault.markets(pairing.market);
        if (!isActive || netPayout >= int256(maxNetPayout)) return 0;

        uint256 half = vault.totalVaultLiquidityUsdc() / 2;
        uint256 reserved = vault.totalReservedUsdc();
        if (reserved >= half) return 0;
        uint256 room = ((half - reserved) * 1e6) / vault.maxPayout(1e6, pairing.profitMultiple);

        stake = potUsdc;
        if (stake > maxStake) stake = maxStake;
        if (stake > room) stake = room;
        if (stake < MIN_STAKE_USDC) stake = 0;
    }

    function nextStep() external view returns (Step) {
        if (positionId != 0) {
            if (!vault.isOpen(positionId)) return Step.Settle;
            if (!endRequested && block.timestamp >= tradeStartedAt + MAX_TRADE_TIME) return Step.End;
        } else {
            if (_nextStake() != 0) return Step.Start;
            if (_potWaitedTooLong()) return Step.Settle;
        }
        // Not worth a transaction for a few cents. The next purchase or sale takes them along
        bool buybackDue = buybackUsdc >= MIN_PAYMENT_USDC && block.timestamp >= buybackAt + BUYBACK_TIME;
        return buybackDue ? Step.Settle : Step.None;
    }

    function info(address holder) external view returns (Info memory i) {
        (uint256 usdcIn, uint256 coins) = _dueBuyback();
        i.coin = address(this);
        i.name = name;
        i.symbol = symbol;
        i.creator = creator;
        i.launchedAt = launchedAt;
        i.feeBps = feeBps;
        i.pairing = pairing;
        i.positionId = positionId;
        i.potUsdc = potUsdc;
        i.buybackUsdc = buybackUsdc - usdcIn;
        i.boughtBackUsdc = boughtBackUsdc + usdcIn;
        i.poolUsdc = poolUsdc + usdcIn;
        i.poolCoins = balanceOf[address(this)] - coins;
        i.supply = totalSupply - coins;
        i.volumeUsdc = volumeUsdc;
        i.creatorUsdc = creatorPaid + creatorDue;
        i.swapCount = _swaps.length;
        i.tradeCount = _trades.length;
        i.balance = balanceOf[holder];
    }

    /// @notice What a purchase gets, after the fee.
    function quoteBuy(uint256 usdcIn) external view returns (uint256 coins) {
        (uint256 due, uint256 burned) = _dueBuyback();
        coins = _coinsFor(usdcIn - _feeOn(usdcIn), poolUsdc + due, balanceOf[address(this)] - burned);
    }

    /// @notice What a sale pays, after the fee.
    function quoteSell(uint256 coins) external view returns (uint256 usdcOut) {
        (uint256 due, uint256 burned) = _dueBuyback();
        usdcOut = _usdcFor(coins, poolUsdc + due, balanceOf[address(this)] - burned);
        usdcOut -= _feeOn(usdcOut);
    }

    /// @notice Purchases and sales, oldest first, in the layout of _record.
    function getSwaps(uint256 from, uint256 count) external view returns (uint256[] memory) {
        return _slice(_swaps, from, count);
    }

    /// @notice The trades that have ended, oldest first, in the layout of _collect.
    function getTrades(uint256 from, uint256 count) external view returns (uint256[] memory) {
        return _slice(_trades, from, count);
    }

    function _slice(uint256[] storage all, uint256 from, uint256 count) internal view returns (uint256[] memory part) {
        if (from >= all.length) return part;
        if (count > all.length - from) count = all.length - from;
        part = new uint256[](count);
        for (uint256 i = 0; i < count; i++) {
            part[i] = all[from + i];
        }
    }

    /// @dev Each coin has a domain of its own, so a signature for one coin is worth nothing for another.
    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("Alvion Coin")),
                keccak256(bytes("1")),
                block.chainid,
                address(this)
            )
        );
    }

    function hashSell(address seller, uint256 coins, uint256 minUsdc, uint256 validBefore, uint256 nonce)
        public
        view
        returns (bytes32)
    {
        bytes32 structHash = keccak256(abi.encode(SELL_TYPEHASH, seller, coins, minUsdc, validBefore, nonce));
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(), structHash));
    }
}
