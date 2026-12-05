# Blocks fixture

A paragraph with **bold** and *italic* before the blocks. <!-- the absolute-path image mentioned below is created at verify time as /tmp/wb-abs-image.png -->

## Fenced code

```python
def hello():
    return "world"
```

```
plain fence, no language
```

## Indented code

    indented code line one
    indented code line two

## Quotes

> A simple quote line.
> spanning two lines.
>
> > Nested depth two.
> >
> > > Depth three here.

## Lists

- first bullet
- second bullet with **bold** inside
- third

1. ordered one
2. ordered two

- [ ] unchecked task
- [x] checked task
- [X] uppercase checked

## Horizontal rule

Text above the rule.

---

Text below the rule.

Setext heading one
==================

Setext heading two
------------------

## Images

![Red square](assets/red.png)

![Percent encoded](assets/my%20images/blue%20square.png)

![Angle bracketed](<assets/my images/blue square.png>)

![Absolute tmp](</tmp/wb-abs-image.png>)

![Missing file](assets/does-not-exist.png)

![Remote https](https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg/320px-Example.jpg)

Inline image ![inline](assets/red.png) inside a paragraph line.

![Http rejected](http://example.com/never-loaded.png)

## Table

| Name  | Value | Notes |
|-------|-------|-------|
| alpha | 1     | first |
| beta  | 22    | second |

## Trailing paragraph

A final paragraph after everything.
