---
title: Math fixture
author: Workbench
---

# Math rendering

Inline math: $x^2 + y^2 = z^2$ in a sentence, and another $e^{i\pi} + 1 = 0$ here.

Not math: costs $5 and $10 total.

Also not math (space after opening): $ x$ here.

Also not math (space before closing): $x $ here.

Also not math (digit after closing): $x$5 here.

Escaped opening dollar: \$x$ literal.

Two in one line: a $x$ b $y$ c.

Inline math in code stays code: `$x$`.

## Block math

$$
\int_0^\infty e^{-x^2} dx = \frac{\sqrt{\pi}}{2}
$$

Another block:

$$
\sum_{i=1}^n i = \frac{n(n+1)}{2}
$$

Unclosed block math runs to end of document when last:

```python
def hello():
    return "world"
```

```
plain fence no language
```

$$
f(x) = x^2
