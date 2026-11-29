@AGENTS.md

# About This Project

Golf DesCartes: a front-end-only math puzzle game. Tune two controls so the point
(x, y) lands in the hole; hidden constants stay masked until the hole is over.
Each hole must keep exactly one perfect setting of its two controls.

- `app/levels.ts`: hole definitions, hole generation, explore-mode curves
- `app/expr.ts`: tiny expression tree (evaluate, render, text)
- `app/game.tsx`: the game UI (client component)

# Deployment

Deployed via Vercel Git integration. Push to a branch for a preview deployment;
merge to `main` for production. No need to use the Vercel CLI.
