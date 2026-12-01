import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "frontend/public/proof");
const work = mkdtempSync(join(tmpdir(), "degree-circuit-"));
const run = (tool, args, input) => execFileSync(process.execPath, [
  join(root, "node_modules", ".bin", tool), ...args,
], { cwd: work, input, stdio: [input ? "pipe" : "inherit", "inherit", "inherit"] });
const snark = (...args) => run("snarkjs", args);
const contribute = (...args) => run("snarkjs", args, randomBytes(48).toString("hex") + "\n");

try {
  copyFileSync(join(root, "circuits/degree.circom"), join(work, "degree.circom"));
  cpSync(join(root, "node_modules/circomlib/circuits"), join(work, "circomlib/circuits"), { recursive: true });
  run("circom2", ["degree.circom", "--r1cs", "--wasm"]);
  snark("powersoftau", "new", "bn128", "10", "initial.ptau");
  contribute("powersoftau", "contribute", "initial.ptau", "contributed.ptau");
  snark("powersoftau", "prepare", "phase2", "contributed.ptau", "final.ptau");
  snark("groth16", "setup", "degree.r1cs", "final.ptau", "initial.zkey");
  contribute("zkey", "contribute", "initial.zkey", "degree.zkey");
  snark("zkey", "export", "verificationkey", "degree.zkey", "verification_key.json");
  mkdirSync(output, { recursive: true });
  for (const [source, target] of [
    ["degree_js/degree.wasm", "degree.wasm"],
    ["degree.zkey", "degree.zkey"],
    ["verification_key.json", "verification_key.json"],
  ]) copyFileSync(join(work, source), join(output, target));
  console.log("Built degree proof artifacts using a local demonstration setup.");
} finally {
  rmSync(work, { recursive: true, force: true });
}
