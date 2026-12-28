// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./AlvionCoin.sol";

/**
 * @title AlvionLaunchpad
 * @notice Launches coins that can be paired with a leveraged trade on Alvion. See AlvionCoin for how they work.
 * @dev The owner can stop new launches and choose who receives Alvion's fees. They have no power over any coin.
 *
 *      Coins have no picture or description here, because nobody could ever take those down again. The website keeps them.
 */
contract AlvionLaunchpad {
    IUsdc public immutable usdc;
    IAlvionVault public immutable vault;
    address public immutable coinCode; // What every coin is a proxy to

    uint256 public constant LAUNCH_FEE_USDC = 1e6; // Pays for the transaction, and keeps junk away
    uint256 public constant MAX_NAME = 32; // Bytes
    uint256 public constant MAX_SYMBOL = 10;
    uint256 public constant MIN_FEE_BPS = 100; // 1%
    uint256 public constant MAX_FEE_BPS = 300; // More would trap buyers: they pay it again when they sell

    address public owner;
    address public feeReceiver;
    bool public paused; // Only stops new launches

    address[] public coins;
    mapping(address => bool) public isCoin;

    struct Launch {
        address creator;
        string name;
        string symbol; // A-Z and 0-9
        uint16 feeBps; // Of every purchase and sale of it, for good
        IAlvionCoin.Pairing pairing;
        uint256 stakeUsdc; // The stake of its first trade. 0 without a trade
        uint256 firstBuyUsdc; // What the creator buys of it at once. Can be 0
    }

    error OnlyOwner();
    error ZeroAddress();
    error LaunchesPaused();
    error OnlyCreator();
    error InvalidText();
    error InvalidFee();
    error InvalidPairing();
    error InvalidStake();
    error PaymentFailed();
    error DeployFailed();

    event CoinLaunched(address indexed coin, address indexed creator, string name, string symbol);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    constructor(address _usdc, address _vault) {
        if (_usdc == address(0) || _vault == address(0)) revert ZeroAddress();
        usdc = IUsdc(_usdc);
        vault = IAlvionVault(_vault);
        coinCode = address(new AlvionCoin(_usdc, _vault));
        owner = msg.sender;
        feeReceiver = msg.sender;
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
    }

    function setFeeReceiver(address receiver) external onlyOwner {
        if (receiver == address(0)) revert ZeroAddress();
        feeReceiver = receiver;
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    // ==========================================
    // LAUNCHING
    // ==========================================

    /// @notice Launches a coin for someone who only signed. Their one signature is the payment of costOf(l) itself
    ///         (EIP-3009), and its nonce holds everything else about the launch, so nobody can change it.
    function launchFor(Launch calldata l, uint256 validBefore, uint256 salt, uint8 v, bytes32 r, bytes32 s)
        external
        returns (address coin)
    {
        usdc.receiveWithAuthorization(l.creator, address(this), costOf(l), 0, validBefore, hashLaunch(l, salt), v, r, s);
        coin = _launch(l);
    }

    /// @notice The same for a creator who sends the transaction. They must have approved costOf(l).
    function launch(Launch calldata l) external returns (address coin) {
        if (msg.sender != l.creator) revert OnlyCreator(); // Nobody can launch a coin in somebody else's name
        if (!usdc.transferFrom(msg.sender, address(this), costOf(l))) revert PaymentFailed();
        coin = _launch(l);
    }

    function _launch(Launch calldata l) internal returns (address coin) {
        if (paused) revert LaunchesPaused();
        _checkTexts(l);
        if (l.feeBps < MIN_FEE_BPS || l.feeBps > MAX_FEE_BPS) revert InvalidFee();
        _checkPairing(l);

        coin = _clone(coinCode);
        coins.push(coin);
        isCoin[coin] = true;

        _pay(feeReceiver, LAUNCH_FEE_USDC);
        _pay(coin, l.stakeUsdc + l.firstBuyUsdc);
        AlvionCoin(coin).launch(l.name, l.symbol, l.creator, l.feeBps, l.pairing, l.stakeUsdc, l.firstBuyUsdc);
        emit CoinLaunched(coin, l.creator, l.name, l.symbol);
    }

    function _checkTexts(Launch calldata l) internal pure {
        bytes calldata symbol = bytes(l.symbol);
        if (bytes(l.name).length == 0 || bytes(l.name).length > MAX_NAME) revert InvalidText();
        if (symbol.length == 0 || symbol.length > MAX_SYMBOL) revert InvalidText();
        for (uint256 i = 0; i < symbol.length; i++) {
            bytes1 c = symbol[i];
            if (!((c >= "A" && c <= "Z") || (c >= "0" && c <= "9"))) revert InvalidText();
        }
    }

    function _checkPairing(Launch calldata l) internal view {
        IAlvionCoin.Pairing calldata p = l.pairing;
        if (p.leverage == 0) {
            if (l.stakeUsdc != 0) revert InvalidStake();
            return;
        }
        (bool isActive,, uint256 maxLeverage, uint256 maxStake,,,,) = vault.markets(p.market);
        if (!isActive || p.leverage > maxLeverage || p.profitMultiple < 1 || p.profitMultiple > 10) revert InvalidPairing();
        if (l.stakeUsdc < AlvionCoin(coinCode).MIN_STAKE_USDC() || l.stakeUsdc > maxStake) revert InvalidStake();
    }

    function _pay(address to, uint256 amount) internal {
        if (amount > 0 && !usdc.transfer(to, amount)) revert PaymentFailed();
    }

    /// @dev A minimal proxy (EIP-1167).
    function _clone(address code) internal returns (address coin) {
        bytes memory creation =
            abi.encodePacked(hex"3d602d80600a3d3981f3363d3d373d3d3d363d73", code, hex"5af43d82803e903d91602b57fd5bf3");
        assembly ("memory-safe") {
            coin := create(0, add(creation, 32), mload(creation))
        }
        if (coin == address(0)) revert DeployFailed();
    }

    // ==========================================
    // VIEWS
    // ==========================================

    function costOf(Launch calldata l) public pure returns (uint256) {
        return LAUNCH_FEE_USDC + l.stakeUsdc + l.firstBuyUsdc;
    }

    /// @notice The nonce of the payment for a launch.
    function hashLaunch(Launch calldata l, uint256 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(l, salt));
    }

    function coinCount() external view returns (uint256) {
        return coins.length;
    }

    /// @notice Coins in the order they were launched, with the balances of `holder`.
    function getCoins(uint256 from, uint256 count, address holder) external view returns (IAlvionCoin.Info[] memory list) {
        count = _limit(from, count);
        list = new IAlvionCoin.Info[](count);
        for (uint256 i = 0; i < count; i++) {
            list[i] = AlvionCoin(coins[from + i]).info(holder);
        }
    }

    /// @notice What the engine has to do for each of these coins.
    function nextSteps(uint256 from, uint256 count)
        external
        view
        returns (address[] memory list, IAlvionCoin.Step[] memory steps)
    {
        count = _limit(from, count);
        list = new address[](count);
        steps = new IAlvionCoin.Step[](count);
        for (uint256 i = 0; i < count; i++) {
            list[i] = coins[from + i];
            steps[i] = AlvionCoin(list[i]).nextStep();
        }
    }

    function _limit(uint256 from, uint256 count) internal view returns (uint256) {
        if (from >= coins.length) return 0;
        uint256 left = coins.length - from;
        return count < left ? count : left;
    }
}
