// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.34;

import {Market} from "midnight/interfaces/IMidnight.sol";

struct BlueMarketParams {
    address loanToken;
    address collateralToken;
    address oracle;
    address irm;
    uint256 lltv;
}

interface IBlueBuyCallbackFactory {
    function MIDNIGHT() external view returns (address);
    function BLUE() external view returns (address);
    function callbackOf(address owner, bytes32 salt) external view returns (address);
    function createBlueBuyCallback(address owner, bytes32 salt) external returns (address);
}

interface IBlueBuyCallback {
    function buyerAssetsBound(bytes32 id, Market memory market, address buyer, bytes memory data)
        external
        view
        returns (uint256);
}

interface IBlue {
    function idToMarketParams(bytes32 id) external view returns (BlueMarketParams memory);
    function position(bytes32 id, address owner) external view returns (uint256, uint128, uint128);
    function supply(BlueMarketParams memory params, uint256 assets, uint256 shares, address owner, bytes memory data)
        external
        returns (uint256, uint256);
    function withdraw(BlueMarketParams memory params, uint256 assets, uint256 shares, address owner, address receiver)
        external
        returns (uint256, uint256);
}
