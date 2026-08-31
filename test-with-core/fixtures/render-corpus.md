# Rendering corpus

> Every construct mkdwn promises to render, in one document, so the golden snapshot
> covers the pipeline and not just the happy path.

## Text

Emphasis, **strong**, `inline code`, ~~strike~~, a link to [the docs](https://example.com/docs),
a fragment link to [math](#math), and an autolink-free URL: https://example.com/plain.

## Lists

1. ordered
2. items
   - nested unordered
     - [x] done task
     - [ ] open task

## Callouts

:::note
A note with a [link](https://openai.com/).
:::

:::warning
Watch out.
:::

:::details
Folded extra text.
:::

## Math

Inline `$\sigma(f)$` is fine and so is display:

$$
\mathcal{L}(\theta) = -\frac{1}{N}\sum_{i=1}^{N}\log p_\theta(y_i \mid x_i)
$$

```mermaid
flowchart LR
  A["push"] --> B{"lint ok?"}
  B -->|yes| C[("R2 + D1")]
  B -->|no| D["422"]
```

## Table

| Column | Type | Notes |
| --- | --- | --- |
| id | text | primary key |
| v | integer | monotonic |

## Code

```python
def backoff(n: int) -> float:
    return min(2**n * 0.25, 8.0)
```

```
fence with no language
```

## Footnotes

A claim that needs a footnote[^note].

[^note]: And here it is, with a [source](https://example.com/src).

## HTML that must not survive

<div onclick="steal()"><img src=x onerror="steal()"></div>

<iframe src="https://evil.example/"></iframe>

<svg><style><a id="</style><img src=x onerror=alert(1)>"></style></svg>

## Definition list term

Headings never skip a level here, so the document is valid by construction and the
snapshot stays reviewable.
