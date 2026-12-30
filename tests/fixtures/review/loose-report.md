# Report

**DONE · cart**

Graph: api → store → screens

## Findings

### 1. BUG (high)

**`src/cart/api.ts:12`** · a refused save is shown as saved · `setSaved(true)` before the answer · set it after · quick · clear
   Plan: files: `src/cart/api.ts` · visible: the mark comes later

**2.** FLOW · private outside · `src/till/Pay.tsx:8 → src/cart/lib/lock.ts:3` · the till reads the lock itself · export a selector · large · disputed: the till may own it · move the lock, or a selector · a selector

3) Drift · medium · src/cart/total.ts:4, src/till/total.ts:9 · two sums with other rounding · one helper · clear · quick

- 4. DEBT · `src/cart/old.ts:1` · nobody imports it · remove · quick · held: the admin may load it by name

| # | Class | Place | What | Size | Mark |
| --- | --- | --- | --- | --- | --- |
| 5 | BUG (low) | `src/cart/Row.tsx:30` | the key is the index | quick | settled 2026-01-31 |

## Contract

- cart · add private src/cart/lib/lock.ts#lock · it is read from outside

## Questions

- **Q1** · contract · `src/cart/api.ts:12 → src/till/Pay.tsx:8`, who retries
- Q2 — feature:auth — does a sign-out clear the cart?

## Checked, fine:

- the store · `src/cart/store.ts:4`

## Not reached

- **N1** · reading · whether a refusal frees the lock · rests: 2 · files: `src/cart/lib/lock.ts`, `src/cart/api.ts`
- N2 · device: the price on a cold start · rests on 3
