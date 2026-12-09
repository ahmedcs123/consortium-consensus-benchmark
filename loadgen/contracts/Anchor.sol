// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// Credential-anchoring contract for the Besu arm. Same logic as the Fabric chaincode
/// (fabric/chaincode/anchor/index.js):
///   anchor(credHash, issuer, meta) stores the record once and rejects duplicates;
///   verify(credHash) returns the record or reverts if unknown.
contract Anchor {
    struct Record {
        string issuer;
        string meta;
        address submitter;
        uint64 blockTime;
    }

    mapping(bytes32 => Record) private records;

    error AlreadyAnchored(bytes32 credHash);
    error NotFound(bytes32 credHash);

    event Anchored(bytes32 indexed credHash, address indexed submitter);

    function anchor(bytes32 credHash, string calldata issuer, string calldata meta) external {
        if (records[credHash].blockTime != 0) revert AlreadyAnchored(credHash);
        records[credHash] = Record(issuer, meta, msg.sender, uint64(block.timestamp));
        emit Anchored(credHash, msg.sender);
    }

    function verify(bytes32 credHash)
        external
        view
        returns (string memory issuer, string memory meta, address submitter, uint64 blockTime)
    {
        Record storage r = records[credHash];
        if (r.blockTime == 0) revert NotFound(credHash);
        return (r.issuer, r.meta, r.submitter, r.blockTime);
    }
}
