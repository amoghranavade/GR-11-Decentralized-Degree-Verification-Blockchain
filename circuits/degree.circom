pragma circom 2.1.0;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/bitify.circom";

template MastersOrHigher() {
    signal input commitment;
    signal input level;
    signal input salt;

    (level - 2) * (level - 3) === 0;
    component saltBits = Num2Bits(128);
    saltBits.in <== salt;
    component hash = Poseidon(2);
    hash.inputs[0] <== level;
    hash.inputs[1] <== salt;
    hash.out === commitment;
}

component main {public [commitment]} = MastersOrHigher();
