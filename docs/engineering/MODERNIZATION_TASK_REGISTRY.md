# EDMS Archive modernization task registry

Registry baseline: `engineering/enterprise-modernization` at `a5cd1a85dc00341bbfdc2b705a08fb2457ccf54f`. Open integration PR: https://github.com/zeiad6/Edms-archive/pull/2. Product version: `1.1.0`; newest existing release/tag: `v1.1.0`.

By owner instruction, **GLM-5.3-Flash** is the primary orchestrator model and Step 5 Preview is the independent reviewer model. Kimi K3.1 Pro is no longer the assigned lead.

## Model verification

| Model | Exact catalog ID | Context window | Tool call | Structured output | Licensing / usage restriction |
|---|---|---:|---|---|---|
| GLM-5.3-Flash | `nvidia/z-ai/glm-5.3-flash` | 1,000,000 | yes | yes | NVIDIA API Trial Terms; the model-specific license page was blocked at inspection, so no further license detail is claimed. |
| Step 5 Preview | `nvidia/stepfun-ai/step-5-preview` | 1,048,576 | yes | no | NVIDIA API Trial Terms + NVIDIA Open Model Agreement + StepFun Model License 1.0. |
| Nemotron 3 Ultra 550B A55B | `nvidia/nvidia/nemotron-3-ultra-550b-a55b` | 1,000,000 | yes | no | NVIDIA API Trial Terms + OpenMDW License 1.1. |
| Mistral Large 4 | `nvidia/mistralai/mistral-large-4-1t-a52b` | 262,144 | yes | yes | NVIDIA API Trial Terms; deployment or customization requires contacting Mistral. |
| Nemotron 3.5 Super VL 120B A12B | `nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b` | 1,000,000 | yes | yes | NVIDIA API Trial Terms + OpenMDW License 1.1. |
| Nemotron 3.5 Lightning 30B A3B | `nvidia/nvidia/nemotron-3.5-lightning-30b-a3b` | 262,144 | yes | yes | NVIDIA API Trial Terms + OpenMDW License 1.1. |

All six models above were verified live through successful isolated subagent invocations on 2026-12-11. This file is the durable record of that verification; the subagent outputs themselves are not stored in the repository. Rate limits are not published in the catalog; observe and record them during actual use rather than assuming a limit.

## Worktrees and branches

| Agent branch | Worktree path | Assigned model | Owned scope |
|---|---|---|---|
| `agent/orchestrator-glm` | `/home/kali/.local/share/opencode/worktree/c7a077/agent/orchestrator-glm` | GLM-5.3-Flash | Task registry, integration decisions, release gate report. |
| `agent/security` | `/home/kali/.local/share/opencode/worktree/c7a077/agent/security` | Nemotron 3 Ultra 550B A55B | Secret-scan fixture and security findings. |
| `agent/database` | `/home/kali/.local/share/opencode/worktree/c7a077/agent/database` | Nemotron 3 Ultra 550B A55B | Migration/backup/restore correctness. |
| `agent/backend` | `/home/kali/.local/share/opencode/worktree/c7a077/agent/backend` | Mistral Large 4 | Business workflows and API route correctness. |
| `agent/ui` | `/home/kali/.local/share/opencode/worktree/c7a077/agent/ui` | Nemotron 3.5 Super VL 120B A12B | React/UI lifecycle and accessibility. |
| `agent/electron` | `/home/kali/.local/share/opencode/worktree/c7a077/agent/electron` | Step 5 Preview | Electron, Windows, OCR, scanner, PDF runtime. |
| `agent/devops` | `/home/kali/.local/share/opencode/worktree/c7a077/agent/devops` | GLM-5.3-Flash | GitHub Actions and dependency/supply-chain gates. |
| `agent/qa` | `/home/kali/.local/share/opencode/worktree/c7a077/agent/qa` | Nemotron 3.5 Lightning 30B A3B | Test strategy, E2E, performance evidence. |

## Integration rules

1. One task, one owner, one set of files.
2. Never force-push and never rewrite published release history.
3. Each agent commits only to its own branch and does not push.
4. The integration target remains `engineering/enterprise-modernization`.
5. All executable validation runs on GitHub-hosted runners; no local build or test results are claimed.
6. Physical scanner support, Authenticode signing, and any other unverified capability remain explicit limitations unless verified.
