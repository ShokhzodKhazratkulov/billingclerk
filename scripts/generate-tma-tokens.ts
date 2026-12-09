import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { generateTmaTokenCss } from "../src/lib/tma/platform/token-css";

const outputPath = resolve(process.cwd(), "src/app/tma/tokens.css");

async function main(): Promise<void> {
  await writeFile(outputPath, generateTmaTokenCss(), "utf8");
  console.log(`Generated ${outputPath}`);
}

main().catch((error: unknown) => {
  console.error("Failed to generate TMA tokens", error);
  process.exitCode = 1;
});
