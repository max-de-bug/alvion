// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev One of Chainlink's price feeds that any contract may read for free.
interface IPriceFeed {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80);
}

/**
 * @title AlvionPriceVerifier
 * @notice Checks the signed prices that the vault trades at.
 * @dev Alvion signs the prices itself: scripts/prices.mjs takes them from Nado's order book, which Ink can't read. So
 *      whoever has that key could sign a false price. To limit that, each price is also compared with a guard, a
 *      price feed on Ink that Alvion doesn't control, and refused if it is more than MAX_DIFFERENCE_BPS away.
 *
 *      That limits the damage, but doesn't prevent it: at 1000x, even a price that is 0.1% wrong decides a trade. If
 *      the key is stolen, the owner replaces it with setSigner.
 *
 *      The guard is slow: it has a new price after a move of about 0.1%, or an hour. In a fast market an honest price
 *      can be too far away for a moment. Then it is refused, and accepted as soon as the guard has caught up.
 */
contract AlvionPriceVerifier {
    /// @dev The start of a report, in the layout of AlvionPerpVault.Report.
    struct Report {
        bytes32 feedId;
        uint32 validFromTimestamp;
        uint32 observationsTimestamp;
        uint192 nativeFee;
        uint192 linkFee;
        uint32 expiresAt;
        int192 price; // 18 decimals
    }

    struct Feed {
        bool exists;
        IPriceFeed guard; // Zero: prices are only checked by their signature. Never on Ink's mainnet
        uint256 scale; // From the guard's decimals to 18
    }

    uint256 public constant BPS = 10_000;
    /// @notice How far a price may be from its guard. In a day of December 2026, honest ones were up to 0.8% away.
    uint256 public constant MAX_DIFFERENCE_BPS = 100;
    /// @notice A guard's price from up to this many seconds later counts too, because the guard follows slowly.
    uint256 public constant GUARD_DELAY = 60;
    /// @notice A guard without news for longer than this has stopped. It should have some every hour.
    uint256 public constant MAX_GUARD_AGE = 2 hours;
    /// @notice How far a price's time may be ahead of Ink's clock.
    /// @dev The vault gives trades a time after the newest price it has seen. Without a limit, one false price from
    ///      the year 2100 would lock all trades in. The clock can really be behind, after an outage of Ink.
    uint256 public constant MAX_AHEAD = 1 hours;
    uint256 private constant INK_MAINNET = 57073;

    address public owner;
    address public signer; // Whose signature makes a price valid
    mapping(bytes32 => Feed) public feeds;

    event SignerChanged(address signer);
    event FeedAdded(bytes32 indexed feedId, address guard);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error OnlyOwner();
    error ZeroAddress();
    error FeedExists();
    error UnknownFeed();
    error GuardNeeded();
    error BadSignature();
    error FromTheFuture();
    error GuardUnavailable();
    error TooFarFromGuard();

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    constructor(address _signer) {
        if (_signer == address(0)) revert ZeroAddress();
        owner = msg.sender;
        signer = _signer;
        emit SignerChanged(_signer);
    }

    /// @notice Replaces the key that signs prices. Everything signed with the old one stops being valid at once.
    function setSigner(address _signer) external onlyOwner {
        if (_signer == address(0)) revert ZeroAddress();
        signer = _signer;
        emit SignerChanged(_signer);
    }

    /// @notice Adds a price and its guard. A price keeps its guard for good, so not even the owner can take it away.
    function addFeed(bytes32 feedId, address guard) external onlyOwner {
        if (feeds[feedId].exists) revert FeedExists();
        if (guard == address(0) && block.chainid == INK_MAINNET) revert GuardNeeded();
        uint256 scale = guard == address(0) ? 0 : 10 ** (18 - IPriceFeed(guard).decimals());
        feeds[feedId] = Feed({exists: true, guard: IPriceFeed(guard), scale: scale});
        emit FeedAdded(feedId, guard);
    }

    function transferOwnership(address _newOwner) external onlyOwner {
        if (_newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, _newOwner);
        owner = _newOwner;
    }

    /// @notice Returns the report inside `payload` if it is valid, and reverts if it isn't.
    /// @dev Payload and report are laid out like Chainlink Data Streams' (schema V3), and so is this function. A vault
    ///      could therefore use Chainlink's own verifier instead of this one.
    function verify(bytes calldata payload, bytes calldata) external payable returns (bytes memory) {
        (bytes32[3] memory context, bytes memory body, bytes32[] memory rs, bytes32[] memory ss, bytes32 rawVs) =
            abi.decode(payload, (bytes32[3], bytes, bytes32[], bytes32[], bytes32));
        if (rs.length != 1 || ss.length != 1) revert BadSignature();
        bytes32 hash = keccak256(abi.encodePacked(keccak256(body), context));
        address recovered = ecrecover(hash, uint8(rawVs[0]) + 27, rs[0], ss[0]);
        if (recovered == address(0) || recovered != signer) revert BadSignature();

        Report memory report = abi.decode(body, (Report));
        if (report.observationsTimestamp > block.timestamp + MAX_AHEAD) revert FromTheFuture();
        Feed memory feed = feeds[report.feedId];
        if (!feed.exists) revert UnknownFeed();
        if (address(feed.guard) != address(0)) _checkGuard(feed, report.price, report.observationsTimestamp);
        return body;
    }

    /// @dev Passes if the price is close to one that the guard had at `time`, or in the GUARD_DELAY seconds after it.
    function _checkGuard(Feed memory feed, int256 price, uint256 time) internal view {
        (uint80 latest, int256 answer, uint256 updatedAt) = _latestRound(feed.guard);
        uint80 round = latest;
        if (updatedAt > time) (round, answer, updatedAt) = _roundAt(feed.guard, latest, time);
        if (updatedAt + MAX_GUARD_AGE < time) revert GuardUnavailable();

        while (!_isClose(price, answer, feed.scale)) {
            if (round == latest) revert TooFarFromGuard();
            (answer, updatedAt) = _round(feed.guard, ++round);
            if (updatedAt > time + GUARD_DELAY) revert TooFarFromGuard();
        }
    }

    /// @dev The round that was the newest at `time`. Looks back in steps that double, and then halves the last one.
    function _roundAt(IPriceFeed guard, uint80 latest, uint256 time)
        internal
        view
        returns (uint80 round, int256 answer, uint256 updatedAt)
    {
        // A round id is the number of the feed's version, in the upper bits, and then a number that counts from 1
        uint80 first = (latest >> 64 << 64) + 1;
        uint80 after_ = latest;
        uint80 step = 1;
        while (true) {
            if (after_ == first) revert GuardUnavailable();
            round = after_ - first > step ? after_ - step : first;
            (answer, updatedAt) = _round(guard, round);
            if (updatedAt <= time) break;
            after_ = round;
            step *= 2;
        }
        while (after_ - round > 1) {
            uint80 middle = round + (after_ - round) / 2;
            (int256 middleAnswer, uint256 middleUpdatedAt) = _round(guard, middle);
            if (middleUpdatedAt > time) after_ = middle;
            else (round, answer, updatedAt) = (middle, middleAnswer, middleUpdatedAt);
        }
    }

    function _latestRound(IPriceFeed guard) internal view returns (uint80 round, int256 answer, uint256 updatedAt) {
        (round, answer,, updatedAt,) = guard.latestRoundData();
        if (answer <= 0 || updatedAt == 0) revert GuardUnavailable();
    }

    function _round(IPriceFeed guard, uint80 round) internal view returns (int256 answer, uint256 updatedAt) {
        (, answer,, updatedAt,) = guard.getRoundData(round);
        if (answer <= 0 || updatedAt == 0) revert GuardUnavailable();
    }

    function _isClose(int256 price, int256 answer, uint256 scale) internal pure returns (bool) {
        if (price <= 0) return false;
        uint256 a = uint256(price);
        uint256 b = uint256(answer) * scale;
        return (a > b ? a - b : b - a) * BPS <= b * MAX_DIFFERENCE_BPS;
    }
}
