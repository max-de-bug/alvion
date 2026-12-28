// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./TestBase.sol";
import "../AlvionLaunchpad.sol";

/// @dev Adds a launchpad to the vault, and coins to trade with.
abstract contract LaunchpadBase is TestBase {
    AlvionLaunchpad internal pad;
    address internal fees = address(0xFEE5);
    uint256 internal constant CREATOR_KEY = 0xC0DE;
    address internal creator;
    uint256 internal constant STAKE = 10 * USD;
    uint16 internal feeBps = 100; // Of the coins that are launched from here on

    function setUp() public virtual override {
        super.setUp();
        pad = new AlvionLaunchpad(address(usdc), address(vault));
        pad.setFeeReceiver(fees);
        creator = fund(vm.addr(CREATOR_KEY));
        approve(creator, address(pad));
        showPrice();
    }

    function approve(address who, address spender) internal {
        vm.prank(who);
        usdc.approve(spender, type(uint256).max);
    }

    function btcUp(uint16 leverage, uint8 profitMultiple) internal pure returns (IAlvionCoin.Pairing memory) {
        return IAlvionCoin.Pairing("BTC", true, leverage, profitMultiple);
    }

    function draft(IAlvionCoin.Pairing memory pairing, uint256 stake, uint256 firstBuy)
        internal
        view
        returns (AlvionLaunchpad.Launch memory)
    {
        return AlvionLaunchpad.Launch(creator, "Moon Cat", "MOON", feeBps, pairing, stake, firstBuy);
    }

    function launch(IAlvionCoin.Pairing memory pairing, uint256 stake) internal returns (AlvionCoin coin) {
        AlvionLaunchpad.Launch memory l = draft(pairing, stake, 0);
        vm.prank(creator);
        coin = AlvionCoin(pad.launch(l));
        approve(alice, address(coin));
        approve(bob, address(coin));
    }

    function buy(AlvionCoin coin, address who, uint256 amount) internal returns (uint256) {
        vm.prank(who);
        return coin.buy(amount, 0);
    }

    function sell(AlvionCoin coin, address who, uint256 amount) internal returns (uint256) {
        vm.prank(who);
        return coin.sell(amount, 0);
    }

    /// @dev The engine starts the coin's trade and brings its price.
    function start(AlvionCoin coin) internal returns (uint256 id) {
        vm.prank(engine);
        id = vault.openPositionOf(address(coin));
        wait(vault.PRICE_DELAY());
        vault.setEntryPrice(id, report("BTC"));
        wait(1);
    }

    /// @dev The price of 1 billion coins in USDC, without anything that is still due.
    function valueOf(AlvionCoin coin) internal view returns (uint256) {
        IAlvionCoin.Info memory i = coin.info(address(0));
        return (i.poolUsdc * coin.SUPPLY()) / i.poolCoins;
    }

    /// @dev Outside of a trade every USDC the coin holds is accounted for, and the pool never pays out more than it has.
    function assertCoinAccounted(AlvionCoin coin) internal view {
        uint256 known = coin.poolUsdc() - coin.VIRTUAL_USDC() + coin.potUsdc() + coin.buybackUsdc() + coin.creatorDue()
            + coin.alvionDue();
        uint256 held = usdc.balanceOf(address(coin));
        bool waiting = coin.positionId() != 0 && !vault.isOpen(coin.positionId()); // For _collect
        if (waiting) assertTrue(held >= known, "the coin has less than it owes");
        else assertEq(held, known, "the coin's USDC is not accounted for");
        assertTrue(
            coin.poolUsdc() * coin.balanceOf(address(coin)) >= coin.VIRTUAL_USDC() * coin.SUPPLY(), "the pool lost value"
        );
    }
}

/// @dev USDC as Circle could change it: it calls whoever it pays.
contract CallingUSDC is MockUSDC {
    function _transfer(address from, address to, uint256 amount) internal override {
        super._transfer(from, to, amount);
        (bool ok,) = to.call(abi.encodeCall(Reenterer.paidBy, (from)));
        ok; // Most of those who are paid have no such function
    }
}

/// @dev Tries everything that moves a coin's USDC while the coin pays it.
contract Reenterer {
    uint256 public refused;

    function paidBy(address coin) external {
        IAlvionCoin.Pairing memory none;
        bytes[8] memory calls = [
            abi.encodeCall(AlvionCoin.launch, ("Moon Cat", "MOON", address(this), 100, none, 0, 0)),
            abi.encodeCall(AlvionCoin.buy, (1e6, 0)),
            abi.encodeCall(AlvionCoin.buyFor, (address(this), 1e6, 0, 0, 0, 0, 0, 0)),
            abi.encodeCall(AlvionCoin.sell, (1e18, 0)),
            abi.encodeCall(AlvionCoin.sellFor, (address(this), 1e18, 0, 0, 0, 0, 0, 0)),
            abi.encodeCall(AlvionCoin.nextTrade, (1)),
            abi.encodeCall(AlvionCoin.settle, ()),
            abi.encodeCall(AlvionCoin.forceEndTrade, ())
        ];
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok, bytes memory reason) = coin.call(calls[i]);
            if (!ok && bytes4(reason) == IAlvionCoin.Reentrancy.selector) refused++;
        }
    }
}

contract LaunchpadTest is LaunchpadBase {
    // --- Launching ---

    function test_LaunchingTakesTheFeeTheStakeAndTheFirstPurchase() public {
        uint256 before = usdc.balanceOf(creator);
        AlvionLaunchpad.Launch memory l = draft(btcUp(100, 3), STAKE, 20 * USD);
        vm.prank(creator);
        AlvionCoin coin = AlvionCoin(pad.launch(l));

        assertEq(before - usdc.balanceOf(creator), 31 * USD, "paid");
        assertEq(usdc.balanceOf(fees), 1 * USD, "launch fee");
        assertEq(coin.potUsdc(), STAKE + 0.1e6, "pot: the stake and 0.5% of the purchase");
        assertTrue(coin.balanceOf(creator) > 0, "the creator has coins");
        assertEq(coin.balanceOf(creator) + coin.balanceOf(address(coin)), coin.SUPPLY(), "all coins");
        assertEq(coin.creator() == creator ? 1 : 0, 1, "creator");
        assertTrue(pad.isCoin(address(coin)), "known");
        assertTrue(keccak256(bytes(coin.name())) == keccak256("Moon Cat"), "name");
        assertTrue(keccak256(bytes(coin.symbol())) == keccak256("MOON"), "symbol");
        IAlvionCoin.Info memory i = pad.getCoins(0, 10, creator)[0];
        assertEq(i.balance, coin.balanceOf(creator), "balance in the list");
        assertEq(i.pairing.leverage, 100, "leverage in the list");
        assertCoinAccounted(coin);
    }

    function test_OneSignatureLaunchesACoin() public {
        AlvionLaunchpad.Launch memory l = draft(btcUp(100, 3), STAKE, 5 * USD);
        l.name = "A name of thirty-two characters.";
        (uint8 v, bytes32 r, bytes32 s) = signPayment(CREATOR_KEY, address(pad), 16 * USD, pad.hashLaunch(l, 7));

        AlvionLaunchpad.Launch memory other = draft(btcUp(100, 3), STAKE, 5 * USD);
        vm.expectRevert(); // Nobody can change what was signed
        pad.launchFor(other, now_ + 60, 7, v, r, s);
        other.name = l.name;
        other.feeBps = 300;
        vm.expectRevert(); // Not even only the fee
        pad.launchFor(other, now_ + 60, 7, v, r, s);

        uint256 gas = gasleft();
        address coin = pad.launchFor(l, now_ + 60, 7, v, r, s);
        assertTrue(gas - gasleft() < 1_500_000, "the largest launch costs more gas than the engine allows");
        assertTrue(AlvionCoin(coin).balanceOf(creator) > 0, "launched");

        vm.expectRevert(); // Nor use it twice
        pad.launchFor(l, now_ + 60, 7, v, r, s);
    }

    function test_RefusesLaunchesOutsideTheLimits() public {
        AlvionLaunchpad.Launch memory l = draft(btcUp(100, 3), STAKE, 0);
        l.symbol = "moon";
        refuse(l, AlvionLaunchpad.InvalidText.selector);
        l.symbol = "MOONMOONMOO";
        refuse(l, AlvionLaunchpad.InvalidText.selector);
        l.symbol = "MOON";
        l.name = "";
        refuse(l, AlvionLaunchpad.InvalidText.selector);
        l.name = "A name of thirty-three characters";
        refuse(l, AlvionLaunchpad.InvalidText.selector);
        l.name = "Moon Cat";
        l.feeBps = 99;
        refuse(l, AlvionLaunchpad.InvalidFee.selector);
        l.feeBps = 301;
        refuse(l, AlvionLaunchpad.InvalidFee.selector);
        refuse(draft(btcUp(1001, 3), STAKE, 0), AlvionLaunchpad.InvalidPairing.selector);
        refuse(draft(btcUp(100, 0), STAKE, 0), AlvionLaunchpad.InvalidPairing.selector);
        refuse(draft(btcUp(100, 11), STAKE, 0), AlvionLaunchpad.InvalidPairing.selector);
        refuse(draft(IAlvionCoin.Pairing("DOGE", true, 1, 3), STAKE, 0), AlvionLaunchpad.InvalidPairing.selector);
        refuse(draft(btcUp(100, 3), 5 * USD - 1, 0), AlvionLaunchpad.InvalidStake.selector);
        refuse(draft(btcUp(100, 3), MAX_BET + 1, 0), AlvionLaunchpad.InvalidStake.selector);
        refuse(draft(btcUp(0, 0), STAKE, 0), AlvionLaunchpad.InvalidStake.selector);
        refuse(draft(btcUp(100, 3), STAKE, USD / 2), IAlvionCoin.BuyTooSmall.selector);
        pad.setPaused(true);
        refuse(draft(btcUp(100, 3), STAKE, 0), AlvionLaunchpad.LaunchesPaused.selector);
    }

    function refuse(AlvionLaunchpad.Launch memory l, bytes4 reason) internal {
        vm.prank(creator);
        vm.expectRevert(reason);
        pad.launch(l);
    }

    function test_NobodyLaunchesInSomebodyElsesName() public {
        AlvionLaunchpad.Launch memory l = draft(btcUp(100, 3), STAKE, 0);
        l.creator = bob;
        refuse(l, AlvionLaunchpad.OnlyCreator.selector);
        (uint8 v, bytes32 r, bytes32 s) = signPayment(CREATOR_KEY, address(pad), 11 * USD, pad.hashLaunch(l, 1));
        vm.expectRevert(); // The payment has to come from the creator
        pad.launchFor(l, now_ + 60, 1, v, r, s);
        assertEq(pad.coinCount(), 0, "no coin");
    }

    function test_OnlyTheLaunchpadSetsUpACoin() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        vm.expectRevert(IAlvionCoin.OnlyLaunchpad.selector);
        coin.launch("X", "X", alice, 100, btcUp(1, 1), 0, 0);
        AlvionCoin code = AlvionCoin(pad.coinCode());
        vm.expectRevert(IAlvionCoin.OnlyLaunchpad.selector);
        code.launch("X", "X", alice, 100, btcUp(1, 1), 0, 0);
    }

    function test_OnlyTheOwnerManagesTheLaunchpad() public {
        vm.prank(alice);
        vm.expectRevert(AlvionLaunchpad.OnlyOwner.selector);
        pad.setPaused(true);
        vm.prank(alice);
        vm.expectRevert(AlvionLaunchpad.OnlyOwner.selector);
        pad.setFeeReceiver(alice);
        vm.prank(alice);
        vm.expectRevert(AlvionLaunchpad.OnlyOwner.selector);
        pad.transferOwnership(alice);
    }

    // --- Buying and selling ---

    function test_APurchaseSplitsItsFee() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        uint256 creatorBefore = usdc.balanceOf(creator);
        uint256 quote = coin.quoteBuy(1_000 * USD);
        uint256 coins = buy(coin, alice, 1_000 * USD);

        assertEq(coins, quote, "as quoted");
        assertEq(coins, (coin.SUPPLY() * 990) / uint256(5_990), "constant product");
        assertEq(coin.potUsdc(), STAKE + 5 * USD, "0.5% to the pot");
        assertEq(usdc.balanceOf(creator) - creatorBefore, 3 * USD, "0.3% to the creator, at once");
        assertEq(usdc.balanceOf(fees), 1 * USD + 2 * USD, "0.2% to Alvion");
        assertCoinAccounted(coin);
    }

    function test_TheCreatorChoosesTheFee() public {
        feeBps = 300;
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        uint256 creatorBefore = usdc.balanceOf(creator);
        uint256 quote = coin.quoteBuy(1_000 * USD);

        assertEq(buy(coin, alice, 1_000 * USD), quote, "as quoted");
        assertEq(quote, (coin.SUPPLY() * 970) / uint256(5_970), "3% goes off first");
        assertEq(coin.potUsdc(), STAKE + 15 * USD, "half of it to the pot");
        assertEq(usdc.balanceOf(creator) - creatorBefore, 9 * USD, "30% of it to the creator");
        assertEq(usdc.balanceOf(fees), 1 * USD + 6 * USD, "20% of it to Alvion");
        assertEq(pad.getCoins(0, 1, alice)[0].feeBps, 300, "everybody can see it");
        assertCoinAccounted(coin);
    }

    /// @dev Whatever the fee is, and however crooked the amount.
    function testFuzz_NothingIsLostInAFee(uint256 fee, uint256 amount, uint256 part) public {
        feeBps = uint16(100 + fee % 201);
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        amount = 1 * USD + amount % (WALLET - 1 * USD);
        uint256 quote = coin.quoteBuy(amount);
        assertEq(buy(coin, alice, amount), quote, "a purchase gets what was quoted");
        assertCoinAccounted(coin);

        part = quote / 1_000 + part % (quote - quote / 1_000);
        quote = coin.quoteSell(part);
        assertEq(sell(coin, alice, part), quote, "a sale pays what was quoted");
        assertCoinAccounted(coin);
    }

    function test_TheLastCoinCanAlwaysBeSold() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        buy(coin, alice, 3_000 * USD);
        buy(coin, bob, 777_777_777);
        uint256 quote = coin.quoteSell(coin.balanceOf(alice));
        assertEq(sell(coin, alice, coin.balanceOf(alice)), quote, "as quoted");
        sell(coin, bob, coin.balanceOf(bob));
        assertEq(coin.balanceOf(address(coin)), coin.SUPPLY(), "all coins are back");
        assertTrue(coin.poolUsdc() >= coin.VIRTUAL_USDC(), "the pool paid with its own money");
        assertCoinAccounted(coin);
    }

    function test_NobodyGetsLessThanTheyAccept() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        uint256 quote = coin.quoteBuy(10 * USD);
        vm.prank(alice);
        vm.expectRevert(IAlvionCoin.PriceMoved.selector);
        coin.buy(10 * USD, quote + 1);
        buy(coin, alice, 10 * USD);
        quote = coin.quoteSell(1e18);
        vm.prank(alice);
        vm.expectRevert(IAlvionCoin.PriceMoved.selector);
        coin.sell(1e18, quote + 1);
        vm.prank(bob);
        vm.expectRevert(IAlvionCoin.BalanceTooLow.selector);
        coin.sell(1e18, 0);
    }

    function test_OneSignatureBuysAndOneSells() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        uint256 min = coin.quoteBuy(50 * USD);
        (uint8 v, bytes32 r, bytes32 s) =
            signPayment(ALICE_KEY, address(coin), 50 * USD, keccak256(abi.encode(min, uint256(9))));
        vm.expectRevert(); // A relayer can't lower what the buyer accepts
        coin.buyFor(alice, 50 * USD, min - 1, now_ + 60, 9, v, r, s);
        assertEq(coin.buyFor(alice, 50 * USD, min, now_ + 60, 9, v, r, s), min, "bought");
        vm.expectRevert();
        coin.buyFor(alice, 50 * USD, min, now_ + 60, 9, v, r, s);

        uint256 half = min / 2;
        (v, r, s) = vm.sign(ALICE_KEY, coin.hashSell(alice, half, 1, now_ + 60, 4));
        vm.expectRevert(IAlvionCoin.InvalidSellSignature.selector);
        coin.sellFor(alice, half, 0, now_ + 60, 4, v, r, s);
        vm.expectRevert(IAlvionCoin.InvalidSellSignature.selector);
        coin.sellFor(address(0), half, 1, now_ + 60, 4, 0, 0, 0); // ecrecover answers with this address, too
        coin.sellFor(alice, half, 1, now_ + 60, 4, v, r, s);
        vm.expectRevert(IAlvionCoin.SellAlreadyUsed.selector);
        coin.sellFor(alice, half, 1, now_ + 60, 4, v, r, s);
        (v, r, s) = vm.sign(ALICE_KEY, coin.hashSell(alice, half, 1, now_ + 60, 5));
        wait(60);
        vm.expectRevert(IAlvionCoin.SellExpired.selector);
        coin.sellFor(alice, half, 1, now_, 5, v, r, s);
    }

    function test_ASignatureForOneCoinIsWorthNothingForAnother() public {
        AlvionCoin one = launch(btcUp(100, 3), STAKE);
        AlvionCoin two = launch(btcUp(100, 3), STAKE);
        buy(one, alice, 50 * USD);
        buy(two, alice, 50 * USD);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ALICE_KEY, one.hashSell(alice, 1e18, 1, now_ + 60, 4));
        vm.expectRevert(IAlvionCoin.InvalidSellSignature.selector);
        two.sellFor(alice, 1e18, 1, now_ + 60, 4, v, r, s);
    }

    function test_CoinsMoveLikeAnyToken() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        buy(coin, alice, 50 * USD);
        vm.prank(alice);
        coin.transfer(bob, 5e18);
        vm.prank(alice);
        coin.approve(creator, 3e18);
        vm.prank(creator);
        coin.transferFrom(alice, bob, 3e18);
        assertEq(coin.balanceOf(bob), 8e18, "received");
        vm.prank(creator);
        vm.expectRevert(IAlvionCoin.AllowanceTooLow.selector);
        coin.transferFrom(alice, bob, 1);
        vm.prank(alice);
        vm.expectRevert(IAlvionCoin.InvalidRecipient.selector); // They would be lost in the pool
        coin.transfer(address(coin), 1);
    }

    function test_ACreatorWhoCannotBePaidStopsNobody() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        vm.mockCallRevert(address(usdc), abi.encodeCall(usdc.transfer, (creator, 3 * USD)), "blacklisted");
        buy(coin, alice, 1_000 * USD);
        assertEq(coin.creatorDue(), 3 * USD, "still owed");
        vm.clearMockedCalls();
        uint256 before = usdc.balanceOf(creator);
        coin.settle();
        assertEq(usdc.balanceOf(creator) - before, 3 * USD, "paid later");
        assertCoinAccounted(coin);
    }

    function test_NobodyIsPaidTwiceIfUsdcCallsThemBack() public {
        Reenterer greedy = new Reenterer();
        creator = fund(address(greedy));
        approve(creator, address(pad));
        vm.etch(address(usdc), address(new CallingUSDC()).code);

        AlvionLaunchpad.Launch memory l = draft(btcUp(100, 3), STAKE, 1000 * USD);
        vm.prank(creator);
        AlvionCoin coin = AlvionCoin(pad.launch(l));
        assertEq(usdc.balanceOf(creator), WALLET - 1011 * USD + 3 * USD, "0.3% of their own purchase, once");
        assertEq(greedy.refused(), 8, "everything else waits until the launch is done");
        assertCoinAccounted(coin);

        approve(alice, address(coin));
        buy(coin, alice, 1000 * USD);
        assertEq(usdc.balanceOf(creator), WALLET - 1011 * USD + 6 * USD, "0.3% of another purchase, once");
        assertEq(greedy.refused(), 16, "or until the purchase is done");
        assertCoinAccounted(coin);
    }

    function test_TheHistoryShowsEveryPurchaseAndSale() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        buy(coin, alice, 100 * USD);
        uint256 half = coin.balanceOf(alice) / 2;
        sell(coin, alice, half);
        uint256[] memory swaps = coin.getSwaps(0, 10);
        assertEq(swaps.length, 2, "two");
        assertEq(swaps[0] >> 216, now_, "time");
        assertEq(uint8(swaps[0] >> 208), 1, "a purchase");
        assertEq(uint64(swaps[0] >> 144), 100 * USD, "its size");
        assertEq(uint48(swaps[0]), uint48(uint160(alice)), "whose");
        assertEq(uint8(swaps[1] >> 208), 0, "a sale");
        assertEq(uint96(swaps[1] >> 48), valueOf(coin), "the price after it");
        assertEq(coin.getSwaps(1, 10).length, 1, "from the second one");
        assertEq(coin.getSwaps(2, 10).length, 0, "no more");
    }

    // --- The coin's trade ---

    function test_OnlyTheEngineStartsTrades() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        vm.expectRevert(IAlvionCoin.OnlyVault.selector);
        coin.nextTrade(1);
        vm.prank(alice);
        vm.expectRevert(IAlvionVault.OnlySequencer.selector);
        vault.openPositionOf(address(coin));

        assertStep(coin, IAlvionCoin.Step.Start);
        uint256 id = start(coin);
        IAlvionVault.Position memory p = position(id);
        assertEq(p.marginUsdc, STAKE, "the whole pot");
        assertEq(p.leverage, 100, "leverage");
        assertEq(p.profitMultiple, 3, "target");
        assertEq(vault.totalReservedUsdc(), 27 * USD, "only 2.7 times the stake is set aside");
        assertEq(coin.potUsdc(), 0, "pot");
        assertEq(usdc.allowance(address(coin), address(vault)), 0, "nothing more can be taken");
        assertStep(coin, IAlvionCoin.Step.None);
        vm.prank(engine);
        vm.expectRevert(IAlvionCoin.NoTradeNow.selector); // One at a time
        vault.openPositionOf(address(coin));
    }

    function test_ALostTradeCostsTheHoldersNothing() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        buy(coin, alice, 500 * USD);
        uint256 id = start(coin);
        uint256 value = valueOf(coin);
        uint256 canGet = coin.quoteSell(coin.balanceOf(alice));

        setPrice("BTC", (BTC_PRICE * 99) / 100); // -100% at 100x
        vault.liquidatePosition(id, report("BTC"));
        assertStep(coin, IAlvionCoin.Step.Settle);
        coin.settle();
        assertEq(valueOf(coin), value, "same price");
        assertEq(coin.quoteSell(coin.balanceOf(alice)), canGet, "same money for the holder");
        assertEq(coin.potUsdc(), 0, "the stake is gone");
        uint256[] memory trades = coin.getTrades(0, 1);
        assertEq(trades[0] >> 168, id, "id");
        assertEq(uint64(trades[0] >> 104), 12.5e6, "stake");
        assertEq(uint64(trades[0] >> 40), 0, "payout");
        assertStep(coin, IAlvionCoin.Step.None);
        assertCoinAccounted(coin);
    }

    function test_AWonTradeBuysCoinsBackAndBurnsThem() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        buy(coin, alice, 500 * USD);
        uint256 id = start(coin);
        uint256 value = valueOf(coin);
        setPrice("BTC", (BTC_PRICE * 104) / 100); // +400%, paid out at 3 times the stake
        vault.takeMaxProfit(id, report("BTC"));
        coin.settle();

        uint256 win = (12.5e6 * 27) / 10; // 3 times the stake minus 10%
        assertEq(coin.potUsdc(), 12.5e6, "the stake is back in the pot");
        assertEq(coin.buybackUsdc(), win, "the win buys coins back");
        assertEq(valueOf(coin), value, "nothing at once");
        wait(30 minutes);
        coin.settle();
        assertEq(coin.boughtBackUsdc(), win / 2, "half after half of the time");
        wait(1 hours);
        assertEq(coin.info(alice).boughtBackUsdc, win, "all of it, even before anyone does it");
        value = valueOf(coin);
        coin.settle();
        assertEq(valueOf(coin), value, "the views already counted it");
        assertTrue(coin.totalSupply() < coin.SUPPLY(), "burned");
        assertEq(
            coin.totalSupply(), coin.balanceOf(address(coin)) + coin.balanceOf(alice), "every coin belongs to someone"
        );
        sell(coin, alice, coin.balanceOf(alice));
        assertCoinAccounted(coin);
    }

    /// @dev Dust from an old buyback must not make a new one happen at once.
    function test_ANewWinIsSpreadOverTheWholeTime() public {
        AlvionCoin coin = launch(btcUp(0, 0), 0);
        buy(coin, alice, 1 * USD); // 0.005 USDC to buy back
        wait(59 minutes);
        coin.settle();
        wait(2);
        coin.settle();
        wait(58 minutes);
        buy(coin, alice, 1_000 * USD); // Adds 5 USDC
        uint256 waiting = coin.buybackUsdc();
        assertTrue(waiting >= 5 * USD, "all of it is waiting");
        wait(36);
        coin.settle();
        assertTrue(waiting - coin.buybackUsdc() <= waiting / 100, "1% of the time, 1% of the money");
    }

    function test_ATradeEndsAfterADay() public {
        AlvionCoin coin = launch(btcUp(2, 3), STAKE);
        uint256 id = start(coin);
        vm.expectRevert(IAlvionCoin.TradeNotOver.selector);
        coin.endTrade();
        wait(1 days);
        assertStep(coin, IAlvionCoin.Step.End);
        coin.endTrade();
        assertStep(coin, IAlvionCoin.Step.None);
        wait(vault.PRICE_DELAY());
        vault.settleClose(id, reportFor("BTC", (BTC_PRICE * 110) / 100, now_, now_)); // +20%
        coin.settle();
        assertTrue(coin.potUsdc() == STAKE && coin.buybackUsdc() == 1.8e6, "the stake is back and the win waits");
        assertStep(coin, IAlvionCoin.Step.Start);
        assertCoinAccounted(coin);
    }

    function test_WithoutTheEngineAnyoneCanEndATrade() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        vm.prank(engine);
        vault.openPositionOf(address(coin)); // And then it stops
        wait(1 days);
        coin.endTrade();
        vm.expectRevert(IAlvionVault.TooEarly.selector);
        coin.forceEndTrade();
        wait(vault.PRICE_DELAY() + vault.FORCE_CLOSE_DELAY());
        vm.prank(bob);
        coin.forceEndTrade();
        assertEq(coin.potUsdc(), STAKE, "the stake is back");
        assertCoinAccounted(coin);
    }

    function test_PeopleComeFirst() public {
        vault.withdrawLiquidity(vault.lpShares(lp) - 100 * USD); // Half of it is 50 USDC
        AlvionCoin coin = launch(btcUp(100, 10), STAKE);
        uint256 id = start(coin);
        assertEq(position(id).marginUsdc, 5_555_555, "only what fits into half of the vault");
        AlvionCoin second = launch(btcUp(100, 10), STAKE);
        assertStep(second, IAlvionCoin.Step.None);
        vm.prank(engine);
        vm.expectRevert(IAlvionCoin.NoTradeNow.selector);
        vault.openPositionOf(address(second));
        open(ALICE_KEY, true, 5 * USD, 100); // People still can
    }

    function test_APotThatCannotBeUsedBuysCoinsBack() public {
        AlvionCoin coin = launch(btcUp(100, 3), STAKE);
        vault.configureMarket("BTC", BTC_FEED, 1000, MAX_BET, MAX_NET_PAYOUT, false);
        assertStep(coin, IAlvionCoin.Step.None);
        wait(7 days);
        assertStep(coin, IAlvionCoin.Step.Settle);
        coin.settle();
        assertTrue(coin.potUsdc() == 0 && coin.buybackUsdc() == STAKE, "the pot buys coins back");
        assertCoinAccounted(coin);
    }

    function test_ALowerLimitAppliesToCoinsToo() public {
        AlvionCoin coin = launch(btcUp(1000, 3), STAKE);
        vault.configureMarket("BTC", BTC_FEED, 50, 7 * USD, MAX_NET_PAYOUT, true);
        IAlvionVault.Position memory p = position(start(coin));
        assertTrue(p.leverage == 50 && p.marginUsdc == 7 * USD, "the market's limits");
    }

    function test_ACoinWithoutATradeBuysBackWithTheFee() public {
        AlvionCoin coin = launch(btcUp(0, 0), 0);
        buy(coin, alice, 1_000 * USD);
        assertTrue(coin.potUsdc() == 0 && coin.buybackUsdc() == 5 * USD, "0.5% waits to buy back");
        assertStep(coin, IAlvionCoin.Step.None);
        wait(1 hours);
        assertStep(coin, IAlvionCoin.Step.Settle);
        coin.settle();
        assertEq(coin.boughtBackUsdc(), 5 * USD, "bought back");
        vm.prank(engine);
        vm.expectRevert(IAlvionCoin.NoTradeNow.selector);
        vault.openPositionOf(address(coin));
    }

    /// @dev A trade has ended and won 27 USDC, but nobody has told the coin yet.
    function launchWithAWin() internal returns (AlvionCoin coin) {
        coin = launch(btcUp(100, 3), STAKE);
        setPrice("BTC", BTC_PRICE);
        uint256 id = start(coin);
        setPrice("BTC", (BTC_PRICE * 104) / 100);
        vault.takeMaxProfit(id, report("BTC"));
    }

    /// @dev A buyer's own money must not count as the win.
    function test_AWinIsBookedBeforeABuyersMoneyArrives() public {
        AlvionCoin coin = launchWithAWin();
        buy(coin, alice, 1_000 * USD);
        assertEq(coin.buybackUsdc(), 27 * USD, "only the win");
        assertCoinAccounted(coin);

        coin = launchWithAWin();
        (uint8 v, bytes32 r, bytes32 s) =
            signPayment(ALICE_KEY, address(coin), 1_000 * USD, keccak256(abi.encode(uint256(0), uint256(9))));
        coin.buyFor(alice, 1_000 * USD, 0, now_ + 60, 9, v, r, s);
        assertEq(coin.buybackUsdc(), 27 * USD, "only the win, when she signs");
        assertCoinAccounted(coin);
    }

    function test_AWinIsBookedBeforeTheNextTradeStarts() public {
        AlvionCoin coin = launchWithAWin();
        uint256 id = start(coin);
        assertEq(position(id).marginUsdc, STAKE, "the stake that came back");
        assertEq(coin.getTrades(0, 10).length, 1, "booked");
        assertEq(coin.buybackUsdc() + coin.boughtBackUsdc(), 27 * USD, "the win");
        assertCoinAccounted(coin);
    }

    function assertStep(AlvionCoin coin, IAlvionCoin.Step expected) internal view {
        assertEq(uint256(coin.nextStep()), uint256(expected), "next step");
    }

    function signPayment(uint256 key, address to, uint256 value, bytes32 nonce)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 structHash = keccak256(
            abi.encode(usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), vm.addr(key), to, value, uint256(0), now_ + 60, nonce)
        );
        return vm.sign(key, keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash)));
    }
}

/// @dev Buys, sells and trades with two coins at random.
contract RandomHolders is LaunchpadBase {
    AlvionCoin[2] internal coins;
    uint256 public bought;
    uint256 public sold;
    uint256 public started;
    uint256 public ended;
    uint256[2] internal lastProduct; // usdc * coins of each pool
    uint256[2] internal lastPrice;
    string internal broken; // A promise that a step broke. Not a revert, because that would undo the step

    function setUp() public override {
        super.setUp();
        coins[0] = launch(btcUp(200, 3), STAKE);
        feeBps = 237; // The site offers steps of 0.1%, but the contract takes any
        coins[1] = launch(btcUp(0, 0), 0);
        usdc.mint(alice, 10_000_000 * USD);
        usdc.mint(bob, 10_000_000 * USD);
    }

    /// @dev Nothing may take value out of a pool, and only a sale may lower a price.
    modifier keepsPromises(bool isSale) {
        _;
        for (uint256 i = 0; i < 2; i++) {
            (uint256 poolUsdc, uint256 poolCoins) = (coins[i].poolUsdc(), coins[i].balanceOf(address(coins[i])));
            uint256 price = (poolUsdc * 1e30) / poolCoins;
            if (poolUsdc * poolCoins < lastProduct[i]) broken = "a pool lost value";
            if (price < lastPrice[i] && !isSale) broken = "a price fell without a sale";
            (lastProduct[i], lastPrice[i]) = (poolUsdc * poolCoins, price);
        }
    }

    function buyAny(uint256 seed) external keepsPromises(false) {
        buy(coins[seed % 2], who(seed), 1 * USD + (seed >> 8) % (3_000 * USD));
        bought++;
    }

    function sellAny(uint256 seed) external keepsPromises(true) {
        AlvionCoin coin = coins[seed % 2];
        uint256 balance = coin.balanceOf(who(seed));
        uint256 amount = (seed >> 4) % 4 == 0 ? balance : (balance * ((seed >> 8) % 100)) / 100;
        if (coin.quoteSell(amount) == 0) return;
        sell(coin, who(seed), amount); // Must never fail
        sold++;
    }

    function movePrice(uint256 seed) external {
        uint256 move = (BTC_PRICE * (seed % 200)) / 10_000;
        setPrice("BTC", (seed >> 128) % 2 == 0 ? BTC_PRICE + move : BTC_PRICE - move);
    }

    /// @dev What the engine does.
    function keep(uint256 seed) external keepsPromises(false) {
        AlvionCoin coin = coins[0];
        uint256 id = coin.positionId();
        if (id != 0 && vault.isOpen(id)) {
            try vault.liquidatePosition(id, report("BTC")) {
                ended++;
            } catch {}
            try vault.takeMaxProfit(id, report("BTC")) {
                ended++;
            } catch {}
        }
        for (uint256 i = 0; i < 2; i++) {
            IAlvionCoin.Step step = coins[i].nextStep();
            if (step == IAlvionCoin.Step.Settle) coins[i].settle();
            if (step == IAlvionCoin.Step.Start) {
                start(coins[i]);
                started++;
            }
            if (step == IAlvionCoin.Step.End) {
                id = coin.positionId();
                coin.endTrade();
                wait(vault.PRICE_DELAY());
                vault.settleClose(id, report("BTC"));
                ended++;
            }
        }
        if (seed % 8 == 0) wait(seed % 1 days);
    }

    function pass(uint256 seed) external {
        wait(seed % 40 minutes);
    }

    function who(uint256 seed) internal view returns (address) {
        return (seed >> 2) % 2 == 0 ? alice : bob;
    }

    function check() external view {
        assertFullyAccounted();
        assertTrue(bytes(broken).length == 0, broken);
        for (uint256 i = 0; i < 2; i++) {
            AlvionCoin coin = coins[i];
            assertCoinAccounted(coin);
            uint256 held = coin.balanceOf(alice) + coin.balanceOf(bob);
            assertEq(coin.totalSupply(), held + coin.balanceOf(address(coin)), "every coin belongs to someone");
            // If everyone sold now, the pool's real USDC would be enough
            uint256 all = held == 0 ? 0 : (coin.poolUsdc() * held) / (coin.balanceOf(address(coin)) + held);
            assertTrue(all <= coin.poolUsdc() - coin.VIRTUAL_USDC(), "the pool can't pay everyone");
        }
    }
}

contract LaunchpadMoneyTest is TestBase {
    RandomHolders internal users;

    struct FuzzSelector {
        address addr;
        bytes4[] selectors;
    }

    function setUp() public override {
        users = new RandomHolders();
        users.setUp();
    }

    function targetContracts() external view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(users);
    }

    function targetSelectors() external view returns (FuzzSelector[] memory targets) {
        bytes4[] memory s = new bytes4[](5);
        s[0] = users.buyAny.selector;
        s[1] = users.sellAny.selector;
        s[2] = users.movePrice.selector;
        s[3] = users.keep.selector;
        s[4] = users.pass.selector;
        targets = new FuzzSelector[](1);
        targets[0] = FuzzSelector(address(users), s);
    }

    function invariant_EveryCoinIsBacked() external view {
        users.check();
    }

    /// @dev The test above would also pass if nothing ever happened in it.
    function test_RandomHoldersReallyTrade() external {
        bytes4[] memory actions = this.targetSelectors()[0].selectors;
        uint256 seed = 1;
        for (uint256 i = 0; i < 500; i++) {
            seed = uint256(keccak256(abi.encode(seed)));
            (bool ok,) = address(users).call(abi.encodeWithSelector(actions[seed % 5], seed >> 3));
            assertTrue(ok, "a step that must never fail did");
            users.check();
        }
        assertTrue(users.bought() > 50 && users.sold() > 30, "too few purchases and sales");
        assertTrue(users.started() > 10 && users.ended() > 10, "too few trades");
    }
}
