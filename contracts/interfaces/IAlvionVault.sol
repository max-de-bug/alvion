// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title IAlvionVault
 * @notice Up or down trades with up to 1000x leverage against one USDC vault, on Ink.
 * @dev Units: USDC amounts, USD sizes and prices all use 6 decimals. $45,000.50 is 45_000_500_000.
 */
interface IAlvionVault {
    struct Position {
        uint256 id;
        // These five share one storage slot
        address trader;
        bool isLong;
        bool isOpen;
        uint16 leverage;
        uint64 entryTime; // The second whose price the trade opens at
        bytes32 market; // e.g. "BTC"
        uint256 marginUsdc; // The trader's stake: the most they can lose
        uint256 sizeUsd; // marginUsdc * leverage
        uint256 entryPrice; // 0 until setEntryPrice
        // These three share one storage slot
        uint64 exitTime; // The second whose price it closes at. 0 until its trader asks to close
        uint128 fallbackPrice; // For forceClose: the vault's newest price at that moment. 0 if the trade had none itself
        uint8 profitMultiple; // It is paid out once it has won this many times its stake, before the fee
    }

    /// @dev What to trade, whoever wants it.
    struct Terms {
        bytes32 market;
        bool isLong;
        uint256 marginUsdc;
        uint256 leverage;
        uint256 profitMultiple; // 1 to MAX_PROFIT_MULTIPLE. With less, the vault has to set less aside
    }

    struct Market {
        bool isActive; // New trades allowed. Closing and liquidating always are
        bytes32 feedId; // Whose prices this market uses
        uint256 maxLeverage; // Up to MAX_LEVERAGE. 0 means the market doesn't exist
        uint256 maxMarginUsdc; // The largest stake for one trade
        uint256 maxNetPayoutUsdc; // New trades stop once traders have won this much more than they lost here
        int256 netPayoutUsdc; // What traders have won (+) or lost (-) here, all trades together
        uint128 lastPrice; // The newest price this vault has seen, and the second it is from
        uint64 lastPriceAt;
    }

    // Access
    error OnlyOwner();
    error OnlySequencer();
    error Unauthorized();
    error ZeroAddress();
    error Reentrancy();

    // Signed requests
    error InvalidSignature();
    error TooEarly(); // Signed for a time far ahead, or force-closed too soon
    error RequestExpired(); // Waited longer than MAX_DELAY
    error OrderAlreadyUsed();
    error CloseNotRequested();

    // Trades and limits
    error UnknownMarket();
    error MarketInactive();
    error InvalidLeverage();
    error InvalidMargin(); // Below MIN_MARGIN_USDC or above the market's largest stake
    error InvalidProfitMultiple();
    error InvalidLimit();
    error PayoutLimitReached(); // Traders won too much in this market. The owner has to look at it
    error VaultFull(); // The vault can't set aside this trade's largest possible win
    error PositionNotOpen();
    error AlreadyPriced();
    error NotPricedYet(); // setEntryPrice comes first
    error PositionHealthy();
    error MaxProfitNotReached();

    // Prices
    error UnsupportedFeed(); // Its reports would have another layout than Report
    error PriceFeedFixed(); // A market keeps the feed it was created with
    error WrongReport(); // For another coin or another moment
    error OraclePriceUnavailable();

    // Money
    error UsdcTransferFailed();
    error DepositTooSmall();
    error InvalidShares();
    error LiquidityInUse(); // Set aside for the open trades' largest possible wins
    error SolvencyInvariantViolated();

    event PositionOpened(
        uint256 indexed positionId,
        address indexed trader,
        bytes32 indexed market,
        bool isLong,
        uint256 marginUsdc,
        uint256 leverage,
        uint256 sizeUsd,
        uint256 entryTime
    );

    event PositionPriced(uint256 indexed positionId, address indexed trader, uint256 entryPrice);

    /// @param pnlUsdc What the trader won after the fee (+), or lost (-)
    event PositionClosed(uint256 indexed positionId, address indexed trader, int256 pnlUsdc, uint256 exitPrice);

    event PositionLiquidated(
        uint256 indexed positionId,
        address indexed trader,
        address indexed liquidator,
        uint256 price
    );

    event CloseRequested(uint256 indexed positionId, address indexed trader, uint256 exitTime);

    event MarketConfigured(
        bytes32 indexed market,
        bytes32 feedId,
        uint256 maxLeverage,
        uint256 maxMarginUsdc,
        uint256 maxNetPayoutUsdc,
        bool isActive
    );

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event SequencerChanged(address indexed sequencer);

    event LiquidityAdded(address indexed provider, uint256 usdcAmount, uint256 sharesMinted);
    event LiquidityRemoved(address indexed provider, uint256 sharesBurned, uint256 usdcReturned);

    /// @notice Gives a trade its opening price. Anyone may bring the report that covers its entryTime.
    function setEntryPrice(uint256 positionId, bytes calldata signedReport) external;

    /// @notice Fixes the second whose price a trade closes at. Only its trader may ask, and can't take it back.
    function requestClose(uint256 positionId) external;

    /// @notice Closes a trade whose trader asked for it. Anyone may bring the report that covers its exitTime.
    function settleClose(uint256 positionId, bytes calldata signedReport) external returns (int256 pnlUsdc);

    /// @notice Closes a trade whose trader asked FORCE_CLOSE_DELAY ago and nobody settled, at its fallbackPrice.
    function forceClose(uint256 positionId) external returns (int256 pnlUsdc);

    /// @notice Pays out a trade that has won the most it can. Anyone may call this.
    function takeMaxProfit(uint256 positionId, bytes calldata signedReport) external returns (int256 pnlUsdc);

    /// @notice Ends a trade that has lost LIQUIDATION_LOSS_BPS of its stake. Anyone may call this and keeps the rest.
    function liquidatePosition(uint256 positionId, bytes calldata signedReport) external;

    /// @notice Shows the vault a newer price, from the last MAX_PRICE_AGE seconds.
    function updatePrice(bytes32 market, bytes calldata signedReport) external;

    function getOpenPositions(address trader) external view returns (Position[] memory);

    function isOpen(uint256 positionId) external view returns (bool);

    /// @notice The most a trade with this stake can win, after the fee. The vault sets it aside while the trade is open.
    function maxPayout(uint256 marginUsdc, uint256 profitMultiple) external pure returns (uint256);

    function totalVaultLiquidityUsdc() external view returns (uint256);

    function totalReservedUsdc() external view returns (uint256);

    /// @dev The fields of Market.
    function markets(bytes32 market)
        external
        view
        returns (
            bool isActive,
            bytes32 feedId,
            uint256 maxLeverage,
            uint256 maxMarginUsdc,
            uint256 maxNetPayoutUsdc,
            int256 netPayoutUsdc,
            uint128 lastPrice,
            uint64 lastPriceAt
        );

    function checkSolvencyInvariant() external view returns (bool isSolvent, uint256 totalAssets, uint256 totalLiabilities);
}

/**
 * @title IContractTrader
 * @notice A contract that trades with its own money, such as a coin of the launchpad.
 * @dev It can't sign trades like a person, so the vault asks it. It must let the vault take the stake, which is paid back
 *      to it with a plain transfer when the trade ends.
 */
interface IContractTrader {
    /// @notice The vault is about to open the trade `positionId` for this contract. Reverts if it wants none now.
    function nextTrade(uint256 positionId) external returns (IAlvionVault.Terms memory);
}
