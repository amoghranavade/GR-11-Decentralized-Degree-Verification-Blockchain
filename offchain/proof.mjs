import { degreeCommitment } from "./credential.mjs";

export async function proveDegree(degree, commitment, { wasm, zkey }) {
  if (Number(degree.level) < 2) throw new Error("This degree does not meet the Master's threshold");
  if (degreeCommitment(degree.level, degree.salt) !== commitment) {
    throw new Error("Degree does not match the issuer's commitment");
  }
  const { groth16 } = await import("snarkjs");
  const { proof, publicSignals } = await groth16.fullProve({
    commitment, level: String(degree.level), salt: BigInt(degree.salt).toString(),
  }, wasm, zkey, undefined, undefined, { singleThread: true });
  if (publicSignals.length !== 1 || publicSignals[0] !== commitment) {
    throw new Error("The proof does not match the credential commitment");
  }
  return proof;
}

export async function verifyDegree(commitment, proof, verificationKey) {
  if (verificationKey.nPublic !== 1 || proof?.protocol !== "groth16" || proof.curve !== "bn128") return false;
  try {
    const { groth16 } = await import("snarkjs");
    return await groth16.verify(verificationKey, [commitment], proof);
  } catch {
    return false;
  }
}
