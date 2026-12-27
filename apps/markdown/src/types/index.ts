export type ViewMode = "split" | "editor" | "preview" | "live";

export interface MarkdownDocument {
  path: string | null;
  content: string;
  modified: boolean;
}

export const WELCOME_DOCUMENT = `# Welcome to Rocktier Markdown

A fast, private Markdown editor. Your files stay on your machine — nothing is uploaded, ever.

## Start Where You Are

This document is the demo: it renders while you type. Switch views from the toolbar — editor only, split, or preview. Scroll one side, and the other follows.

Type \`# \` for a heading, \`## \` for a subheading. Every heading lands in the sidebar outline; click one to jump straight to it.

## CommonMark + GFM, Rendered

**Bold**, *italic*, ~~strikethrough~~, links, tables and task lists.

- [x] Tables and task lists
- [x] Syntax highlighting in 20 languages
- [x] Math, typeset by KaTeX

### Code

\`\`\`rust
fn main() {
    let message = "Hello, Rocktier!";
    println!("{message}");
}
\`\`\`

### Math

Inline math sits inside a sentence — the area of a circle is $A = \\pi r^2$ — or takes a line of its own:

$$
e^{i\\pi} + 1 = 0
$$

### Shortcuts

| Action | Shortcut |
| --- | --- |
| Save | \`Ctrl/Cmd + S\` |
| Find & replace | \`Ctrl/Cmd + F\` |
| Export PDF | \`Ctrl/Cmd + Shift + P\` |
| Sidebar | \`Ctrl/Cmd + \\\` |

## Your Draft Is Safe

A few seconds after you stop typing, a recovery copy is written to disk. If the app ever quits unexpectedly, the next launch offers to bring it back.

Your files themselves are saved only when you save them — with \`Ctrl/Cmd + S\`, or the toolbar. No cloud, no account, no sync.

---

*Rocktier Markdown — Fast. Private. Beautiful.*
`;

/**
 * 内置技术样张（C3-b）：首次空态 / 工具栏一键载入。
 * 覆盖代码、表格、Mermaid 源码、LaTeX 与多级大纲，全部为离线本地内容。
 */
export const TRY_SAMPLE_DOCUMENT = `# Building a Local-First Sync Engine

> A complete technical sample: architecture notes, runnable code, comparison tables, a Mermaid diagram, and the math behind retry budgets.

## 1. Design Goals

The engine must keep editing instant even when the network is slow, and it must never lose a keystroke. Every write lands locally first; syncing becomes a background reconciliation problem.

- [x] Local writes are durable before acknowledgment
- [x] Conflicts are detected per field, not per file
- [x] Offline editing is the default state, not an error
- [ ] Peer-to-peer transport (future work)

## 2. Architecture

### Data Flow

\`\`\`mermaid
flowchart LR
    Editor --> LocalLog[Append-only local log]
    LocalLog --> Replica[Replica state]
    Replica --> Sync[Sync worker]
    Sync --> Remote[(Remote store)]
    Remote --> Sync
\`\`\`

\`\`\`rust
#[derive(Clone, Debug)]
struct Operation {
    id: u64,
    field: String,
    value: String,
    lamport: u64,
}

fn apply(state: &mut BTreeMap<String, String>, op: &Operation) {
    if state.get(&op.field).map(|v| v.as_str()) != Some(op.value.as_str()) {
        state.insert(op.field.clone(), op.value.clone());
    }
}
\`\`\`

### Module Map

| Module | Responsibility | Failure mode |
| --- | --- | --- |
| \`log\` | Durable append-only operations | Truncated tail is ignored |
| \`replica\` | Deterministic state fold | Rebuilds from log |
| \`sync\` | Push / pull batching | Exponential backoff |
| \`codec\` | Compact wire format | Rejects unknown version |

## 3. Retry Budget

A failed sync attempt waits for a jittered exponential delay. The total wait after $n$ retries is bounded by:

$$
T(n) = \\sum_{k=0}^{n-1} \\min\\left(T_0 \\cdot 2^k,\\ T_{\\max}\\right)
$$

With $T_0 = 250\\text{ ms}$ and $T_{\\max} = 30\\text{ s}$, five retries stay under two minutes, which is short enough for a foreground editor and long enough to ride out a transient outage.

## 4. Conflict Resolution

### Last Writer Wins per Field

Each operation carries a Lamport clock. When two replicas diverge, the fold picks the higher clock and a stable tie-breaker; all replicas eventually converge to the same state.

\`\`\`typescript
type Replica = Record<string, { value: string; lamport: number }>;

function merge(a: Replica, b: Replica): Replica {
  const out: Replica = { ...a };
  for (const [key, right] of Object.entries(b)) {
    const left = out[key];
    if (!left || right.lamport > left.lamport) out[key] = right;
  }
  return out;
}
\`\`\`

### Operational Notes

> The local log is the source of truth. Snapshots are only an optimization — deleting one must never change history.

## 5. Checklist Before Shipping

1. Replay a log with a corrupted tail and verify the replica still opens.
2. Simulate two offline editors and confirm both converge after merge.
3. Measure cold start with 100,000 operations; the first paint should not wait for the fold.
4. Export a diagnostic snapshot without any user content or file paths.
`;
