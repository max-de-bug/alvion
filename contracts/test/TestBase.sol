// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../AlvionPerpVault.sol";
import "./mocks/MockUSDC.sol";
import "../AlvionPriceVerifier.sol";

/// @dev The few Foundry cheatcodes used here, so the tests need no external library.
interface Vm {
    function addr(uint256 privateKey) external pure returns (address);
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function prank(address sender) external;
    function warp(uint256 timestamp) external;
    function etch(address target, bytes calldata code) external;
    function chainId(uint256 id) external;
    function expectRevert() external;
    function expectRevert(bytes4 selector) external;
    function expectRevert(bytes calldata data) external;
    function mockCall(address target, bytes calldata data, bytes calldata returned) external;
    function mockCallRevert(address target, bytes calldata data, bytes calldata revertData) external;
    function clearMockedCalls() external;
}

/// @dev Deploys a funded vault with BTC and ETH markets whose prices a test key signs. They have no guard: see Verifier.t.sol.
abstract contract TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    // As scripts/prices.mjs makes them
    bytes32 internal constant BTC_FEED = 0x00036e61646f3a42544300000000000000000000000000000000000000000000;
    bytes32 internal constant ETH_FEED = 0x00036e61646f3a45544800000000000000000000000000000000000000000000;
    uint256 internal constant ORACLE_KEY = 0x04AC1E;

    // Prices and USD amounts have 6 decimals
    uint256 internal constant USD = 1e6;
    uint256 internal constant BTC_PRICE = 45_000 * USD;
    uint256 internal constant ETH_PRICE = 1_500 * USD;
    uint256 internal constant VAULT_SEED = 1_000_000 * USD;
    uint256 internal constant WALLET = 10_000 * USD;
    uint256 internal constant MAX_BET = 100 * USD;
    uint256 internal constant MAX_NET_PAYOUT = 250_000 * USD;

    uint256 internal constant ALICE_KEY = 0xA11CE;
    uint256 internal constant BOB_KEY = 0xB0B;

    AlvionPerpVault internal vault;
    MockUSDC internal usdc;
    AlvionPriceVerifier internal verifier;
    mapping(bytes32 => uint256) internal prices;
    address internal engine = address(0xE291E);
    address internal lp = address(this); // The owner: only they can deposit
    address internal alice;
    address internal bob;
    uint256 internal nextNonce = 1;
    /// @dev The test's clock. block.timestamp may be read before a vm.warp takes effect.
    uint256 internal now_ = 1_800_000_000;

    function setUp() public virtual {
        vm.warp(now_);
        prices["BTC"] = BTC_PRICE;
        prices["ETH"] = ETH_PRICE;

        verifier = new AlvionPriceVerifier(vm.addr(ORACLE_KEY));
        verifier.addFeed(BTC_FEED, address(0));
        verifier.addFeed(ETH_FEED, address(0));
        usdc = new MockUSDC();
        vault = new AlvionPerpVault(address(usdc), address(verifier), engine);
        vault.configureMarket("BTC", BTC_FEED, 1000, MAX_BET, MAX_NET_PAYOUT, true);
        vault.configureMarket("ETH", ETH_FEED, 1000, MAX_BET, MAX_NET_PAYOUT, true);

        alice = fund(vm.addr(ALICE_KEY));
        bob = fund(vm.addr(BOB_KEY));

        usdc.mint(lp, VAULT_SEED);
        vm.prank(lp);
        usdc.approve(address(vault), type(uint256).max);
        vm.prank(lp);
        vault.depositLiquidity(VAULT_SEED);
    }

    function fund(address who) internal returns (address) {
        usdc.mint(who, WALLET);
        vm.prank(who);
        usdc.approve(address(vault), type(uint256).max);
        return who;
    }

    /// @dev The price changes, one second later.
    function setPrice(bytes32 symbol, uint256 price) internal {
        prices[symbol] = price;
        wait(1);
    }

    /// @dev The signed price of this second.
    function report(bytes32 symbol) internal view returns (bytes memory) {
        return reportFor(symbol, prices[symbol], now_, now_);
    }

    /// @dev The engine shows the vault the price of this second.
    function showPrice() internal {
        bytes memory signedReport = report("BTC");
        vm.prank(engine);
        vault.updatePrice("BTC", signedReport);
    }

    function reportFor(bytes32 symbol, uint256 price, uint256 from, uint256 to) internal pure returns (bytes memory) {
        return signReport(symbol == "BTC" ? BTC_FEED : ETH_FEED, int192(int256(price * 1e12)), from, to, ORACLE_KEY);
    }

    function signReport(bytes32 feedId, int192 price, uint256 from, uint256 to, uint256 key)
        internal
        pure
        returns (bytes memory)
    {
        bytes memory body = abi.encode(
            AlvionPerpVault.Report(feedId, uint32(from), uint32(to), 0, 0, uint32(to + 30 days), price, price, price)
        );
        bytes32[3] memory context;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked(keccak256(body), context)));
        bytes32[] memory rs = new bytes32[](1);
        bytes32[] memory ss = new bytes32[](1);
        (rs[0], ss[0]) = (r, s);
        return abi.encode(context, body, rs, ss, bytes32(bytes1(v - 27)));
    }

    function wait(uint256 seconds_) internal {
        now_ += seconds_;
        vm.warp(now_);
    }

    // --- Signed requests ---

    function makeOrder(address trader, bool isLong, uint256 marginUsdc, uint256 leverage)
        internal
        returns (AlvionPerpVault.Order memory)
    {
        return AlvionPerpVault.Order({
            trader: trader,
            market: "BTC",
            isLong: isLong,
            marginUsdc: marginUsdc,
            leverage: leverage,
            signedAt: now_,
            nonce: nextNonce++
        });
    }

    function signOrder(uint256 key, AlvionPerpVault.Order memory order) internal view returns (bytes memory) {
        return signHash(key, vault.hashOrder(order));
    }

    function makeClose(address trader, uint256 positionId) internal view returns (AlvionPerpVault.Close memory) {
        return AlvionPerpVault.Close({trader: trader, positionId: positionId, signedAt: now_});
    }

    function signClose(uint256 key, AlvionPerpVault.Close memory request) internal view returns (bytes memory) {
        return signHash(key, vault.hashClose(request));
    }

    function signHash(uint256 key, bytes32 hash) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, hash);
        return abi.encodePacked(r, s, v);
    }

    /// @dev Signs and places a BTC trade. It has no price yet.
    function place(uint256 key, bool isLong, uint256 marginUsdc, uint256 leverage) internal returns (uint256) {
        AlvionPerpVault.Order memory order = makeOrder(vm.addr(key), isLong, marginUsdc, leverage);
        bytes memory signature = signOrder(key, order);
        vm.prank(engine);
        return vault.openPosition(order, signature);
    }

    /// @dev Places a BTC trade and brings its price, as the engine does.
    function open(uint256 key, bool isLong, uint256 marginUsdc, uint256 leverage) internal returns (uint256 id) {
        id = place(key, isLong, marginUsdc, leverage);
        wait(vault.PRICE_DELAY());
        vault.setEntryPrice(id, report("BTC"));
    }

    function askToClose(uint256 key, uint256 positionId) internal {
        AlvionPerpVault.Close memory request = makeClose(vm.addr(key), positionId);
        vault.requestCloseFor(request, signClose(key, request));
    }

    function close(uint256 key, uint256 positionId) internal returns (int256) {
        askToClose(key, positionId);
        wait(vault.PRICE_DELAY());
        return vault.settleClose(positionId, report("BTC"));
    }

    // --- Reading state ---

    function position(uint256 id) internal view returns (IAlvionVault.Position memory) {
        (, bytes memory data) = address(vault).staticcall(abi.encodeCall(vault.positions, (id)));
        return abi.decode(data, (IAlvionVault.Position));
    }

    function netPayout(bytes32 symbol) internal view returns (int256 paid) {
        (,,,,, paid,,) = vault.markets(symbol);
    }

    /// @dev Every USDC in the vault belongs either to the vault or to an open trade, and the vault's own money
    ///      covers every open trade's largest possible win.
    function assertFullyAccounted() internal view {
        assertEq(
            usdc.balanceOf(address(vault)),
            vault.totalVaultLiquidityUsdc() + vault.totalLockedMarginUsdc(),
            "vault holds more or less than it accounts for"
        );
        assertTrue(vault.totalVaultLiquidityUsdc() >= vault.totalReservedUsdc(), "a possible win is not covered");
    }

    // --- Assertions ---

    error NotEqual(string what, uint256 actual, uint256 expected);
    error NotEqualInt(string what, int256 actual, int256 expected);

    function assertEq(uint256 a, uint256 b, string memory what) internal pure {
        if (a != b) revert NotEqual(what, a, b);
    }

    function assertEq(int256 a, int256 b, string memory what) internal pure {
        if (a != b) revert NotEqualInt(what, a, b);
    }

    function assertTrue(bool ok, string memory what) internal pure {
        require(ok, what);
    }
}
