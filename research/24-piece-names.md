# Piece Names

A feature that splits a face or edge names each piece `<name>.piece(op, k)`, k in OCCT's order ([03](03-topological-naming.md#reference-names-in-the-prototype), `propagate` in [topo.ts](../src/features/src/topo.ts)). A reference that ends in a piece carries the picked piece's centroid, `extrude1.side.front.piece(notch, 2, { near: […] })`, and a changed number is reported ([03, S5](03-topological-naming.md#strategies)). A piece inside a reference has no such check: an edge between a piece and another face, a blend face of such an edge, an earlier split of a name split twice. [03](03-topological-naming.md#limitations-of-this-benchmark) lists it: "S5 only cross-checks the last split level of a name". There, a changed number goes wrong silently: in a block whose front face a notch splits, `edge(block.side.front.piece(notch, 2), notch.side.c)` is the edge right of the notch, and once the outline is drawn the other way round, the left one.

Coordinates in the code would close the gap, but they make references harder to read and edit. This document asks how pieces can be named so that the name itself stays stable.

## When piece numbers change

The [experiment](24-piece-names/experiment/) rebuilds the notched block after edits and gives the identifiers of the piece right of the notch under four schemes: the library's (OCCT's order), the rank of its centroid counted from a fixed corner (x, then y, then z), the rank of its distance from the origin, and the faces it touches that no other piece of the front face does ([SolidCraft's](#prior-art) qualifier). Run it with `nix develop -c pnpm --filter piece-names-experiment experiment`.

| Edit | OCCT's order | from a corner | from the origin | touches only it |
|---|---|---|---|---|
| none | `notch#2` | 2 | 2 | `block.side.right` |
| notch moved, block taller, extruded downwards, wider | `notch#2` | 2 | 2 | `block.side.right` |
| outline drawn clockwise, same segment names | **`notch#1`** | 2 | 2 | `block.side.right` |
| a 2nd notch cut first, left of the notch | `notch2#2/notch#2` | **3** | **3** | `block.side.right` |
| a 2nd notch cut first, right of the notch | `notch2#1/notch#2` | 2 | 2 | none alone; both notches' walls together |
| the block ends inside the notch | gone | gone | gone | gone |

- **OCCT's order follows the direction of what is split** ([03](03-topological-naming.md#kernel-findings)), so only the drawing direction changes it here. A split added before it changes the name's structure (`notch2#2/notch#2`), so the reference fails visibly instead.
- **Ranks by position survive the direction, but count every piece**: one added before it in the order shifts the number silently. They also swap when pieces pass each other ([prior art](#prior-art)).
- **The faces that only it touches** don't depend on direction, position or the number of pieces. A piece between two splits needs two faces. When the 2nd notch splits the piece itself, `block.side.right` names the part next to the right side, which doesn't touch the notch: an edge between it and the notch's wall no longer exists, and the reference fails visibly. Faces are named by the code, not by geometry: drawn with `rect({ from: [60, 0], to: [0, 40] })`, `block.side.right` is the face at x = 0, and a piece named by it follows, as `block.side.right` itself does.

In a model of a user's (a private drawing, not in the repository), a hole's wall is split into 4 pieces, which `SimplifyResult` rebuilds and the library therefore orders by position ([03](03-topological-naming.md#kernel-findings)). Under 6 edits of its parameters, the number of the piece one chamfer refers to changed twice in the library's order (height 15 → 18, the hole 2 mm further right) and once counted from a corner. The rank from the origin didn't change, and the two faces only it touched in the first build told it apart in every other.

## Prior art

- **FreeCAD** numbers pieces in "what OCCT reports to us" ([03](03-topological-naming.md#3-history-based-lineage-naming)). A contributor's fork found that order differing between platforms ([PR #355](https://github.com/sean-de-courcy/FreeCAD/pull/355)): "OCCT stores a round hole's four bend arcs in a PartDesign Pipe (Right corner) in opposite orders on Windows and macOS. A reference to one arc saved on Windows resolved by name to another arc on macOS, silently." Its first fix ordered by position, and failed the same way: "Round 1 ordered every such group by the elements' centres of mass, X first. Its review […] found two silent swaps on ordinary edits where integration's names held: a loft's start and end edges when the top radius passed the bottom one, and a Hole's coaxial faces when its axis tilted through vertical." Three more rounds of geometric keys each found further swaps.
- **SolidCraft** went the same way and back ([naming.md](https://github.com/tangency-labs/solidcraft/blob/main/docs/book/src/dev/naming.md)): "pieces of a split face were numbered by where their centres lay. That guess is right most of the time, and wrong exactly when it matters: […] centres can swap order, and a fillet or a sketch quietly re-attaches to a different face." Now pieces "are told apart by the faces around them that the others lack: `F2:top#[F2:side:l4,F4:side:l4]` is the piece of the block's top bounded by its left wall and the slot's left wall. That survives the slot moving, growing or shrinking. Pieces nothing around them tells apart are numbered (`#1`, `#2`): by what they came from when that differs (the two halves of a circle's wall), else in kernel order and then unverified." An edge needs no piece when it is unique: "when exactly one edge runs between them it is that edge, even after a split of one of its faces." A reference also stores a point the user never sees: of the pieces of a split face, it takes "the one nearest the reference's point, and the feature says it was split". Listing every face that tells a piece apart, once per split, made names long: "A shelled box with rounded corners and 5 × 5 ribs on its floor: the edge between a floor piece and the inner wall is named with 728 characters" ([issue #5860](https://github.com/tangency-labs/solidcraft/issues/5860)).
- **Onshape** keeps identity out of sight ([forum](https://forum.onshape.com/discussion/comment/130217), an Onshape developer): "For each topology created by an operation there is a record of its dependencies allowing us to identify this topology", and "I don't think we are going to expose those details any time soon."

## Options

1. **Normalize sketch loops before extruding** (outer loops counter-clockwise about the sketch's normal, holes clockwise). It removes the one change OCCT's order showed here, at little cost. It doesn't help with pieces added before it, or with pieces `SimplifyResult` rebuilt, which are ordered by position.
2. **A stable order** (counting from a fixed point). It survives the drawing direction, but numbers still shift when a piece is added earlier in the order, and swap when pieces pass each other. FreeCAD's fork and SolidCraft both tried it and dropped it.
3. **Geometry kept outside the code.** The editor stores, for each reference in the model document, the centroids it resolved to, and checks every split level against them, as `near` does now for the last one. The code stays short, and the stored centroids can follow small edits from build to build. But they are only there in the tool: run elsewhere, the model is unchecked, as today. They must only report, never choose, or the code no longer says what the model is. The editor can offer to rewrite the number in the code. Stored per reference, they need a key that survives edits of the code around it, e.g. the feature, parameter and position in a list, and are lost when that changes.
4. **Name pieces by a face that only they touch**, e.g. `block.side.front.beside(block.side.right)`, or `beside(notch.side.c, notch2.side.c)` for a piece that only both faces together tell apart. It changed in no edit measured but the one that split the piece itself. It says something about the model a reader can check, and it fails visibly when the piece no longer borders that face. To stay readable, a name needs the fewest faces, and a piece of a piece must not stack qualifiers (SolidCraft's 728 characters).
5. **Shorter edge names.** A pick writes an edge's faces without their pieces where the edge is unique without them. The user's chamfer edge above would be `edge(extrude10.side.c, move4.move3.move2.extrude9.side["…/rect1.3"])`. That was unique in 6 of the 7 builds; in the other, two edges run between those faces. `.nth(n)` then tells them apart in OCCT's order, an index of the same kind as a piece's.

## Recommendation

Name pieces by the faces that only they touch (4), and write the shortest name that is unique (5). Keep numbers only for pieces nothing around them tells apart, and for `.nth()`. Make those numbers independent of the drawing direction (1), and check them against geometry the editor keeps outside the code (3), so that a changed number is reported, never silently wrong. Drop the visible `near`.

Open:

- **Resolution:** whether `beside` is decided by the neighbours at the time of the split or in the final body. A later fillet between the piece and its neighbour removes the neighbour from the final body.
- **Which faces:** which face a pick chooses when several tell a piece apart, so that it is the one a user expects.
- **Edges:** pieces of edges, told apart by the faces at their ends; edges between the same two faces, told apart the same way instead of by `.nth()`.
- **Existing references:** `.piece(op, k)` in existing models keeps resolving by number.
