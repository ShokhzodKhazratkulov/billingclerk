/**
 * Next.js server-only entrypoint for the shared OpenRouter transport. Operator
 * scripts import openrouter-core directly; application code imports this poison
 * boundary so a client-bundle regression still fails at build time (C-8).
 */
import "server-only";

export * from "@/lib/ai/openrouter-core";
