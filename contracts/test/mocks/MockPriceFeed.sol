// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev A price feed like Chainlink's on Ink: 8 decimals, and round ids that contain the feed's version.
contract MockPriceFeed {
    uint8 public constant decimals = 8;
    uint80 private constant BASE = 3 << 64;

    struct Round {
        int256 answer;
        uint256 updatedAt;
    }

    Round[] private _rounds;

    function push(int256 answer, uint256 updatedAt) external {
        _rounds.push(Round(answer, updatedAt));
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData(BASE + uint80(_rounds.length));
    }

    function getRoundData(uint80 id) public view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = _rounds[id - BASE - 1];
        return (id, r.answer, r.updatedAt, r.updatedAt, id);
    }
}
