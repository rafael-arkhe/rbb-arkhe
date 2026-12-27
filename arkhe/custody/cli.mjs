import { readFileSync, lstatSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonical,
  parseCanonical,
  makePackage,
  replay,
  testTrust,
  LIMITS,
} from "./core.mjs";
import { scenario } from "./scenarios.mjs";
import { verifyCheckpoint } from "./checkpoint.mjs";
import { atomicWriteFile } from "./outbox-store.mjs";

export const CLI_LIMITS = Object.freeze({
  minGenerateCount: 1,
  maxGenerateCount: LIMITS.records,
});

export const CLI_ERROR_CODES = Object.freeze({
  INVALID_QUANTITY: "CLI_INVALID_QUANTITY",
});

export function parseGenerateCount(raw) {
  const text = typeof raw === "string" ? raw : "";
  if (!/^[1-9][0-9]*$/.test(text)) {
    throw new Error(
      `${CLI_ERROR_CODES.INVALID_QUANTITY}: quantidade deve ser inteiro positivo entre ${CLI_LIMITS.minGenerateCount} e ${CLI_LIMITS.maxGenerateCount}`,
    );
  }
  const value = Number(text);
  if (
    !Number.isSafeInteger(value) ||
    value < CLI_LIMITS.minGenerateCount ||
    value > CLI_LIMITS.maxGenerateCount
  ) {
    throw new Error(
      `${CLI_ERROR_CODES.INVALID_QUANTITY}: quantidade deve ser inteiro positivo entre ${CLI_LIMITS.minGenerateCount} e ${CLI_LIMITS.maxGenerateCount}`,
    );
  }
  return value;
}

function read(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > LIMITS.file)
    throw new Error("RESOURCE_LIMIT_OR_FILE");
  return parseCanonical(readFileSync(path));
}

const isMainModule =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command === "generate" && args.length === 2)
      atomicWriteFile(
        args[0],
        canonical(makePackage(scenario(parseGenerateCount(args[1])))),
      );
    else if (command === "trust-fixture" && args.length === 1)
      atomicWriteFile(args[0], canonical(testTrust()));
    else if (command === "verify" && args.length === 2) {
      const pkg = read(args[0]);
      const trust = read(args[1]);
      const result = replay(pkg, trust);
      if (pkg.anchor?.body.checkpoint)
        result.checkpoint = verifyCheckpoint(pkg, trust);
      process.stdout.write(canonical(result) + "\n");
    } else
      throw new Error(
        "Uso: generate PACOTE QUANTIDADE | trust-fixture CONFIANCA | verify PACOTE CONFIANCA",
      );
  } catch (error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  }
}
