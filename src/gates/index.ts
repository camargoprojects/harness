import type { GateHandler } from '../maestro/engine.js';
import type { GateId } from '../config/schemas.js';
import { deliverGate, gh, type GhFn } from './deliver.js';
import { executeGate } from './execute.js';
import { fixGate } from './fix.js';
import { intakeGate } from './intake.js';
import type { GateDeps } from './llm.js';
import { planGate } from './plan.js';
import { retroGate } from './retro.js';
import { reviewGate } from './review.js';
import { verifyGate } from './verify.js';

export function buildHandlers(deps: GateDeps & { home: string }, ghFn: GhFn = gh): Record<GateId, GateHandler> {
  return {
    intake: intakeGate(deps),
    plan: planGate(deps),
    execute: executeGate(deps),
    verify: verifyGate(deps),
    review: reviewGate(deps),
    fix: fixGate(deps),
    deliver: deliverGate(ghFn),
    retro: retroGate(deps),
  };
}
