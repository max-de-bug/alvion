// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title IAlvionCoin
 * @notice A coin of the launchpad: an ERC-20 that is its own exchange, and that can trade up or down on Alvion with a
 *         part of its trading fees.
 * @dev Units: USDC amounts have 6 decimals, coins 18.
 */
interface IAlvionCoin {
    /// @notice The trade a coin is paired with. Fixed when it launches. A leverage of 0 means none.
    struct Pairing {
        bytes32 market; // e.g. "BTC"
        bool isLong;
        uint16 leverage;
        uint8 profitMultiple; // Each trade is paid out once it has won this many times its stake, before the fee
    }

    /// @dev What has to be done next to keep a coin going. Anyone may do it, except starting a trade: see nextTrade.
    enum Step {
        None,
        Settle, // settle(): book a trade that has ended, or buy back what is due
        Start, // vault.openPositionOf(coin)
        End // endTrade()
    }

    struct Info {
        address coin;
        string name;
        string symbol;
        address creator;
        uint64 launchedAt;
        uint16 feeBps; // Of every purchase and sale, in hundredths of a percent
        Pairing pairing;
        uint256 positionId; // The trade it has open in the vault. 0 if none
        uint256 potUsdc; // Waiting for the next trade
        uint256 buybackUsdc; // Waiting to buy coins back and burn them
        uint256 boughtBackUsdc; // Already spent on that
        uint256 poolUsdc; // The pool as the next buyer or seller finds it, with VIRTUAL_USDC
        uint256 poolCoins;
        uint256 supply; // What is left of SUPPLY after burning
        uint256 volumeUsdc;
        uint256 creatorUsdc; // What its creator has earned so far
        uint256 swapCount;
        uint256 tradeCount; // Trades that have ended
        uint256 balance; // Of the holder that was asked for
    }

    error OnlyLaunchpad();
    error OnlyVault();
    error InvalidRecipient();
    error BalanceTooLow();
    error AllowanceTooLow();
    error BuyTooSmall(); // Below MIN_BUY_USDC
    error NothingToSell();
    error PriceMoved(); // The buyer or seller would get less than they accept
    error SellExpired();
    error SellAlreadyUsed();
    error InvalidSellSignature();
    error NoTradeNow(); // nextStep() says what the coin is waiting for
    error TradeNotOver(); // It has not been open for MAX_TRADE_TIME yet
    error CoinPaymentFailed();
    error Reentrancy();

    event Transfer(address indexed from, address indexed to, uint256 amount);
    event Approval(address indexed owner, address indexed spender, uint256 amount);
    event Bought(address indexed buyer, uint256 usdc, uint256 coins);
    event Sold(address indexed seller, uint256 coins, uint256 usdc);
    event TradeStarted(uint256 indexed positionId, uint256 stakeUsdc);
    event TradeEnded(uint256 indexed positionId, uint256 stakeUsdc, uint256 payoutUsdc);
    event BoughtBack(uint256 usdc, uint256 coins);

    function launch(
        string calldata name,
        string calldata symbol,
        address creator,
        uint16 feeBps,
        Pairing calldata pairing,
        uint256 stakeUsdc,
        uint256 firstBuyUsdc
    ) external;

    function info(address holder) external view returns (Info memory);

    function nextStep() external view returns (Step);
}
