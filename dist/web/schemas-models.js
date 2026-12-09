/**
 * zod request schemas of S7's routes (web spec §2.4 model/effort/budget/goal/advisor/plan, §8): all
 * `.strict()`; errors name field paths only (schemas.ts issuePaths).
 */
import { z } from "zod";
import { AGENT_ROLES } from "../agent/orchestrator/roles.js";
import { MAX_BUDGET_USD, MAX_GOAL_CHARS } from "../agent/service/spending-control.js";
import { hasInvisible } from "../lib/sanitize.js";
import { opaqueIdSchema, pidSchema } from "./schemas.js";
/** A model ref (`provider/model[:tag]`, an agent route): printable ASCII, no spaces. */
export const modelRefSchema = z
    .string()
    .min(3)
    .max(200)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:@+/-]*$/u)
    .refine((value) => value.includes("/") && !hasInvisible(value), { message: "invalid ref" });
export const modelBodySchema = z.object({ ref: modelRefSchema, pin: z.boolean() }).strict();
export const effortBodySchema = z.object({ effort: z.enum(["low", "medium", "high", "max"]) }).strict();
const usdSchema = z.number().finite().min(0).max(MAX_BUDGET_USD);
/** `null` removes the cap; 0 is free models only (the TUI's /maxcost 0, decision S7). */
export const budgetBodySchema = z.object({ usd: usdSchema.nullable() }).strict();
const textSchema = (max) => z.string().trim().min(1).max(max).refine((value) => !value.includes("\u0000"), { message: "invalid characters" });
export const goalBodySchema = z
    .object({ goal: textSchema(MAX_GOAL_CHARS).nullable(), budgetUsd: usdSchema.optional(), start: z.boolean() })
    .strict();
export const MAX_ADVISOR_QUESTION_CHARS = 8_000;
export const advisorAskBodySchema = z.object({ question: textSchema(MAX_ADVISOR_QUESTION_CHARS) }).strict();
export const MAX_PLAN_TEXT_CHARS = 2_000;
export const planBodySchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("custom"), text: textSchema(MAX_PLAN_TEXT_CHARS) }).strict(),
    z.object({ kind: z.literal("quick") }).strict(),
]);
export const planIdSchema = opaqueIdSchema;
/** `GET /models?pid=` (the hub's runtime without one). */
export const modelsQuerySchema = z.object({ pid: pidSchema.optional(), refresh: z.enum(["1"]).optional() }).strict();
/** `POST /models/search` (F13: the text rides in the body). */
export const modelSearchBodySchema = z.object({ q: z.string().max(200), pid: pidSchema.optional() }).strict();
export const roleSchema = z.enum(AGENT_ROLES);
export const roleBodySchema = z.object({ model: z.union([z.literal("auto"), modelRefSchema]) }).strict();
export const strategyBodySchema = z.object({ preference: z.enum(["balanced", "free-first", "best-quality"]) }).strict();
