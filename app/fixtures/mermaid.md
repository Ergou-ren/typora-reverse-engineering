# Mermaid fixture

A flowchart:

```mermaid
flowchart LR
  Start --> Edit[Edit document]
  Edit --> Save{Save?}
  Save -->|yes| Done[Written to disk]
  Save -->|no| Edit
```

A sequence diagram:

```mermaid
sequenceDiagram
  participant User
  participant Editor
  participant Disk
  User->>Editor: type text
  Editor->>Editor: debounce 300ms
  Editor->>Disk: flush recovery
  Disk-->>Editor: ack
```

A class diagram:

```mermaid
classDiagram
  class Block {
    +kind
    +from
    +to
  }
  class Renderer {
    +match()
    +render()
  }
  Block <|-- MermaidBlock
  Renderer <|-- MermaidRenderer
```

An invalid diagram (shows the error, never throws):

```mermaid
flowchart LR
  this is not valid mermaid syntax at all ===>>>
```

A non-mermaid fence stays a plain code block:

```js
const not = 'a diagram'
```
