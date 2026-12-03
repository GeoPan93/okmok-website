# Local visual-editor dependencies

These browser-ready UMD bundles are served locally. They require no CDN, package
installation, React runtime, or separate stylesheet at page load.

| File | Package version | Browser global | License |
| --- | --- | --- | --- |
| `moveable.min.js` | `moveable@0.53.0` | `window.Moveable` | `moveable.LICENSE.txt` (MIT) |
| `selecto.min.js` | `selecto@1.26.3` | `window.Selecto` | `selecto.LICENSE.txt` (MIT) |

The versions match the vanilla package manifests in the user-supplied
`moveable-master` and `selecto-master` source downloads. Those folders do not
contain their compiled vanilla distributions, so these exact versions came from
the official npm registry archives:

- <https://registry.npmjs.org/moveable/-/moveable-0.53.0.tgz>
- <https://registry.npmjs.org/selecto/-/selecto-1.26.3.tgz>

Each archive was checked against the registry's SHA-512 integrity value before
reading specific files. No package lifecycle scripts or monorepo build ran.
`manifest.json` records the archive integrity and SHA-256 checksum of every
copied file. The minified scripts, licenses, and source maps are unchanged from
the release archives. Moveable's published minified source map is an empty map;
it is retained exactly as supplied upstream.

Load both ordinary scripts before the editor module:

```html
<script src="vendor/moveable.min.js"></script>
<script src="vendor/selecto.min.js"></script>
<script type="module" src="site-editor.js"></script>
```

## Integration notes for these exact versions

The libraries emit editing events. Application code applies styles and saves the
approved presentation schema; the libraries do not save this website's files.

### Moveable events

- `dragStart` → `drag` → `dragEnd`: initialize a stored translation with
  `event.set([x,y])` or use `setTransform()` for the original transform.
  `drag` includes `beforeTranslate`, `translate`, `transform`, `left`, and `top`.
- `resizeStart` → `resize` → `resizeEnd`: the start event has `set([width,height])`
  and `dragStart` (which may be `false`). A resize emits CSS `width` and `height`
  plus transform information; apply the generated translation as well when a
  left/top handle or a rotated target moves the origin.
- `rotateStart` → `rotate` → `rotateEnd`: initialize rotation with `set(degrees)`
  or `setTransform()`. The update includes `rotation`, `beforeRotation`,
  `transform`, and `afterTransform`.
- `roundStart` → `round` → `roundEnd`: enable `roundable:true`; apply
  `event.target.style.borderRadius = event.borderRadius`. The radius is a CSS
  string and can describe elliptical/multiple-corner values. `roundRelative`
  controls relative radius output. Preserve the full string, or constrain the
  UI deliberately; parsing only the first number loses information.
- All four operations have `*GroupStart`, `*Group`, and `*GroupEnd` equivalents.
  A group event has `targets` and an `events` array of child events. Apply each
  child event to its own `target`; a group is not an automatic DOM wrapper.
- `render` / `renderGroup` expose combined `cssText` and transform changes.
  Apply either the relevant individual-event values or the combined render
  values consistently. Avoid applying both as independent deltas.
- End events include `lastEvent`, `isDrag`, and `isDouble`. Snapshot undo state
  once at the gesture start and commit once at the end, including group edits.
- Call `updateRect()` after application-driven layout changes. `destroy()` removes
  the instance when exiting or rebuilding editing mode.

### Selecto options and coordination

Use an explicit allowlist for `selectableTargets` and an explicit `dragContainer`.
Recommended starting options for this site are `selectByClick:true`,
`selectFromInside:false`, `preventDragFromInside:true`, `hitRate:0`,
`continueSelect:false`, `toggleContinueSelect:'shift'`, `keyContainer:window`,
and `checkInput:true`. Adjust `hitRate` to require more overlap if needed.
`checkInput` protects text inputs and contenteditable text from selection drags.

`select` and `selectEnd` expose `selected`, `added`, and `removed` elements.
`selectEnd` also exposes `isDragStart`, `isDragStartEnd`, and `isClick`.
Stop Selecto's `dragStart` when the target belongs to the editor UI, is a
Moveable handle (`moveable.isMoveableElement(target)`), or belongs to an already
selected target being dragged by Moveable.

For selecting then immediately dragging a new target, upstream's integration
example registers `moveable.waitToChangeTarget()` **before** changing the target,
then calls `moveable.dragStart(event.inputEvent)` when the change completes.
Use this only when `isDragStartEnd` indicates the early selection-ending case.
Rotated targets can use `getElementRect: Moveable.getElementInfo` for accurate
selection geometry. `setSelectedTargets()` synchronizes selection changed by
the application; `destroy()` cleans up the instance.

The constructor's actual default is `selectByClick:true`; an older type comment
states `false`. Set the intended options explicitly instead of relying on that
comment.

### Scientific viewer boundaries

Only presentation elements should enter the selection allowlist. Terrain and
GNSS canvas contents are rendered data, rather than independently editable DOM
objects. Station-label positions are recalculated from their real geographic
coordinates; any presentation offset needs a separate label-offset setting.
Prevent editing gestures from also orbiting terrain or opening observations.
Save responsive layout values by stable element ID and viewport mode, without
serializing the live document or observation arrays.

## Verification

Both bundles parsed and loaded together in a clean Node VM as standalone UMD
scripts. Their `Moveable` and `Selecto` globals and the event names above were
verified. Interaction and layout verification belongs to the application's
browser QA after integration.

Upstream sources: <https://github.com/daybrush/moveable> and
<https://github.com/daybrush/selecto>.
