# Pripyat Azure Pool — a 2 MB fully-procedural walkable scene

[Interactive material comparison](docs/material-study.html) · [Current lightmap metadata](docs/material-bake.json)

The current tower and clock use the CPU port of the separated lightmap kernels at 768 samples per texel and five bounces. Earlier RTX 5090 benchmark captures refer to the previous geometry. Rebuild surface data with `python3 pack_surfaces.py` and the page with `node build.cjs`. The comparison uses normalized Poly Haven channels and identical camera poses. The reference images are renders of this scene.


**One single HTML file (2.08 MB, ~1.13 MB gzipped). No model files, no
texture downloads, no engine assets.** The architecture, materials, water,
decay, vegetation and effects are generated in code at load time; the
lighting is CUDA-baked global illumination validated against path-traced
ground truth from the same geometry. Open `index.html` — or the
[GitHub Pages build](https://pttangent.github.io/pripyat-azure-pool/) —
and walk in: WASD / touch, 1/2 switches 1986 ⇄ ruin, G toggles bounce light.

Size budget: ~330 KB of scene code, ~270 KB baked GI, ~370 KB baked
textures, ~535 KB embedded albedo images (cosmic mosaic + birch — the only
non-procedural pixels, slated for procedural replacement).

---

> **Iron Rule — Create Causes, Observe Effects ("造因看果")**: Every lighting phenomenon (sunlight pools, irregular water-reflection caustics, birch foliage dapple, volumetric Tyndall shafts, floating dust sparkle, multi-bounce turquoise/warm GI, and architectural weathering) emerges directly from physical light sources, shared 3D geometry, and RTX 5090 CUDA path-tracing — zero sourceless cones, zero projected dapple decals, zero highlights baked into albedo textures.

## Quick Access & Controls
- **Walkable Single-File Browser Build**: [index.html](index.html) (`1,499,106` bytes / `1,998,808` base64 chars — safely under the `3,000,000` Gallery limit)
- **Keybindings**:
  - `1` / `2`: Switch between **1986 In Use** (June morning 07:20) and **Present Ruin** (summer afternoon 17:45) — identical shared geometry!
  - `G`: **Toggle 5-bounce baked GI (`bounce` layer ON/OFF)** to directly inspect indirect multi-bounce illumination vs direct sky+sun lighting.
  - `F` + `WASD` / `Q` / `E` / `Shift` + Mouse Drag (or double-click Pointer Lock): Free walk/fly inside the 36×20×11 m hall.
  - `A` / `Home` (Anchor), `B` (NW window/deck backlight), `C` (NE reverse vista): Camera presets.
  - `H`: Hide/show HUD · `P`: Save PNG screenshot.
- **URL Parameters** (for reproducible captures): `?state=inuse|ruin&camera=A|B|C|joint|window|tower|pendant&bounce=0|1&capture&still&time=12`

## Architecture & Pipeline
1. **Shared Single Source of Truth**: [spec.js](src/spec.js) and [architecture.js](src/architecture.js) run identically in **Node.js** (exporting [scene.bin](baker/scene.bin)) and **Browser WebGL2**.
   - The shared export contains 415,590 triangles across both states, above the former combined target of 250,000. The occupied and abandoned scenes individually contain 294,380 and 337,502 exported triangles. The browser includes additional detail. The atlas has 299 charts at a base density of 9.55 texels per metre, with per-chart priority.
   - Variant B includes an open roof and broken panes. The phase-one checklist below describes the earlier intact shell.
2. **RTX 5090 CUDA Path Tracer & Separated GI Baker**: [pathtracer.cu](baker/pathtracer.cu) & [bake_gi.py](bake_gi.py)
   - SAH-binned BVH over all triangles including real alpha-cutout silver birch leaves, clean/dirty glass transmission (`0.86` / `0.42`), analytic wavy pool water refraction/reflection (1986), low-point mirror puddles (Ruin), and 12 warm 2900K Sputnik chandeliers (1986 ON, Ruin OFF).
   - **Ground Truth Reference Renders** (`1280×720`, `256 spp`, `6 bounces`, BVH-traced volumetric single scattering): [gt_inuse.png](baker/gt_inuse.png), [gt_ruin.png](baker/gt_ruin.png).
   - **Separated GI Lightmaps** (`1024×1024` × 4, `768 spp`, `5 bounces`, edge-preserving À-Trous denoised + 14-pass gutter dilation, `199.7 KiB` total HDR WebP embedded in [baked_gi.js](src/baked_gi.js)): `inuse_sky`, `inuse_bounce`, `ruin_sky`, `ruin_bounce`.
3. **Real-Time Residual Optics**:
   - [materials.js](src/materials.js): Strictly gloss-free base albedos (including flat orthographic Soviet cosmic glass-tesserae mosaic, silver birch bark, and botanical birch leaf cutout); all roughness variation, 3-layer rotated non-repeating world-space traces, causal weathering, and physically ray-traced refracted/reflected solar caustics computed in GLSL.
   - [water.js](src/water.js): Mirrored virtual camera with oblique clip plane for real-time planar reflections on the 1986 crystal-clear turquoise pool surface and on Ruin deep-end/shallow-end low-point drain puddles.
   - [effects.js](src/effects.js): Half-res 64-step Interleaved Gradient Noise (IGN) raymarching through the **actual 4096×4096 Three.js directional sun shadow map** + 13-tap depth-aware Gaussian bilateral upsample + Contact SSAO + highlight bloom + ACES filmic tone mapping.

## LOGIC-CHECK.md Verification Signoff (Iteration 5)
| Item | Status | Evidence / Cause Implementation |
|---|---|---|
| Wet pool deck margins (1–2 m) & overflow gutter | PASS | `wetSplash` + lowered shader roughness (`0.08`) + porous darkening around `[5.5..30.5]×[3.75..16.25]` (`inuse.png`, `B_inuse.png`) |
| Pool wall waterline mineral/chlorine ring (both states) | PASS | `wlBand` at `y ≈ -0.03`: pale mineral ring in 1986, heavy dark algae/lime grime in Ruin (`inuse.png`, `ruin.png`, `C_ruin.png`) |
| Starting block / ladder / diving tower drip rings | PASS | `ladderDrip` + `sbDrip` localized around all 4 ladders, 6 starting blocks, and SE diving tower base |
| Window-sill condensation streaks & metal starter rust | PASS | `condStreak` under north sills + subtle `radRust`/`ladRust` in 1986 escalating to heavy downward rust in Ruin (`window`, `C_ruin.png`) |
| Lane float surface ripples & refracted lane lines | PASS | `lanePhase` capillary wave displacement around all 5 lane ropes + Snell-refracted pool floor lines & T-targets (`inuse.png`, `B_inuse.png`) |
| Wet changing-room footpath (1986) | PASS | `footTrack` leading across West deck toward West changing-room portal (`x=0..5.5, z≈10.2`) |
| Roof-leak joints -> vertical wall streaks -> deck rings (Ruin) | PASS | Discrete `leakJointMask(x)` at 5 rib seams (`7.2, 12.6, 18.0, 23.4, 28.8`) aligned vertically from vault -> wall -> deck ring |
| Diagonal rainwater ingress fans matching broken glass (Ruin) | PASS | Both `rainFan` wetness/mold and `glassShardsInst` fan follow exact WNW wind vector (`+0.34x, +1.0z`) below the 6 broken portholes |
| Puddles strictly at low points with evaporation dry rings (Ruin) | PASS | Planar-reflective puddles strictly at deep drain (`y=-4.47`) & shallow drain (`y=-1.385`), framed by pale `evapRing` mineral rims (`ruin.png`) |
| Damp algae only where water + light meet; zero vines | PASS | Zero vines (Phase 1 compliant); damp organic mold restricted strictly to wet rain fans, leak paths, and puddle rims |
| Fallen plaster/tile flakes directly beneath peeling zones | PASS | `flakesInst` clustered strictly below the 5 leaky rib walls & washed toward drained basin edges/deep end |
| Rust flows strictly downward from metal hardware | PASS | `radRust`, `ladRust`, diving platform `below3/5/7` strictly below metallic anchors (`y < anchorY`) |
| Horizontal dust vs cleaner vertical walls; dust sparkles in beams | PASS | `horizDust` gated by `wn.y > 0.45`; dust motes illuminated strictly where `sampleSunShadow(sp) > 0.5` (`ruin.png`, `C_ruin.png`) |
| Tree dapple matches exterior birches & sways in wind | PASS | 3D silver birch trunks + botanical leaf cards with matching vertex wind sway in main & `customDepthMaterial` shadow shaders (`window`, `B_inuse.png`, `C_ruin.png`) |

## Honest Gap Assessment vs Concept Anchor (`concept/v4` Diptych)
Comparison sheets: [iter5/comparison.jpg](iterations/iter5/comparison.jpg) · [iter5/joinery_grid.jpg](iterations/iter5/joinery_grid.jpg)
- **Geometry**: Matches Concept v4 closely (floating Ø3.6 m porthole rings over lower glazed bays, 12 Sputnik chandeliers bolted directly to rib×purlin intersections, arched cosmic mosaic lunette, sweeping SE concrete diving tower, 2-story South gallery). Remaining subtle gap: Concept v4's South gallery upper bays feature arched wall openings and slightly richer sculptural soffit chamfering than our clean prismatic gallery headers; Phase 1 intentionally omits Concept v4 right's sleeping giant and vines (reserved for Phase 2).
- **Lighting**: 5-bounce CPU baked GI + real shadow-map volumetric shafts + physically traced refracted/reflected solar caustics achieve strong parity with both Ground Truth PT and Concept v4 (`G` key visually proves bounce contribution). Remaining subtle gap: In 1986 Camera A, the far 2–3 circular sunlight pools over the 4.5 m deep end are slightly softer than Concept v4 left's artistically stylized bright discs due to physical grazing Fresnel reflection and water depth attenuation; in Ruin, adding localized contact rubble piles & volumetric bounce scatter would further bridge the last ~10% to offline cinematic stills.
- **Materials**: Zero specular highlights baked into base albedos; roughness variation and causal traces computed in world-space shaders without tiled repetition. Remaining subtle gap: macro plaster spalling uses procedural normal/albedo transitions rather than geometric displacement meshes; live interactive FPS and WebXR Quest 3 frame timing were not benchmarked on physical Quest hardware in this pass.

## Lighting studies and remote baking

[Contact sheet](docs/studies.jpg) · [CUDA and WebGL pairs](docs/study-comparison.jpg) · [Time lapse](docs/transition.mp4)

The lighting menu selects twenty-one fixed views. Select the south entrance, walk forward, turn left at the lockers and use the offset opening into the shower room. The back window and roof slots admit daylight. Try 1 and 2 to traverse the twelve-second transition.

The bake (5e651ad9) used the shared scene with 415,590 exported triangles. The browser also renders small details excluded from the bake. Four 1024² maps store separate sky and indirect light at 768 samples per texel. The twenty-one studies, nine walking views and six main views are in `baker/gt_*.jpg`. The older `gt_*_A.png` and `gt_*_B.png` files refer to architectural variants. The live renderer approximates volumetrics, metal reflections and glass. The time lapse interpolates endpoint lightmaps, with discrete changes for some geometry.

Run `npm ci`, then `npm run build`. For fresh local Chrome captures run `npm run capture`. To record the same film, use the following commands with ffmpeg installed.

```sh
MOVIE=20 WIDTH=960 node capture-local.cjs index.html iterations/reel
ffmpeg -framerate 20 -i iterations/reel/%04d.png -c:v libx264 -crf 17 -pix_fmt yuv420p -movflags +faststart iterations/replay.mp4
```

For a new CUDA job install Python NumPy and Pillow. Supply GPU_NODE_TOKEN from the environment. Set GPU_NODE_BASE to the authorized Tailscale host (`http://ai001:8765`) and GPU_NODE_PROXY to an empty string for a direct connection. Keep credentials out of Git.

```sh
python3 gpu_step.py submit-bake
python3 gpu_step.py poll-bake --job "$JOB_ID" --wait 700
npm run build
npm run capture
```

Use the job ID printed by the first command. The submitter exports the scene and camera include. The polling step converts HDR output locally if the remote machine lacks Pillow. Confirm STATUS=DONE before rebuilding.

[Main view comparison](docs/lighting-review.jpg) uses bake 3dd48d37 as reference for both the previous build and the revised build. Changes to geometry, exposure and materials limit direct pixel comparisons.


### Comparing fixed views

Run `python3 compare_views.py iterations/current iterations/baseline` after capturing both builds with the same camera positions. The script uses Pillow and NumPy. [Metrics](docs/lighting.csv) compare both builds to the new CUDA renders. The 27-pose baseline uses the build after the rescue hardware change and before the window debris revision. Both sets are measured against the new bake. The [26-pose baseline](docs/lighting-glass.csv) is the build immediately before two-interface glass, with three new views replayed through the camera API. The [historical 23-pose series](docs/lighting-23.csv) uses bake 2aed94b8 as baseline. The revised CUDA reference includes cobalt lane markings and absorption to the actual underwater intersection.

Each frame is reduced to 160 × 90 display luma samples with a box filter. MAE is mean absolute pixel error on a 0–255 scale. The other columns give mean, standard deviation and percentage below 20. The volume column compares the WebGL image with the entire volumetric pass toggled off at the same time. It includes dust and is not an isolated CUDA shaft measurement.

The interactive display uses fixed exposure by era (1.24 and 1.18) and a separate direct scattering calibration. CUDA uses 1.34 and 1.36. Open the game with `?referenceDisplay&camera=rim` to compare using the CUDA exposure, film curve and gamma without the game’s bloom, vignette or color grade. In [this comparison](docs/matched-exposure.csv), old is the current game display and new is the current reference display. Both are measured against the same CUDA images. Both renderers model 66 glass ribs. Both trace two interfaces. WebGL samples a room cube while CUDA traces the transmitted ray through the scene. Foliage transmission, water shading, paper printing and animated droplets also differ.

[Lighting details](docs/priority.jpg) · [Material details](docs/materials.jpg) · [Half-speed leak close-up](docs/impact.mp4)

```sh
node capture-local.cjs index.html iterations/current
REFERENCE_DISPLAY=1 node capture-local.cjs index.html iterations/reference
python3 compare_views.py iterations/reference iterations/current docs/matched-exposure.csv
IMPACT=1 node capture-local.cjs index.html iterations/impact
ffmpeg -framerate 30 -i iterations/impact/%04d.png -c:v libx264 -crf 16 -pix_fmt yuv420p -movflags +faststart docs/impact.mp4
```


### North window and waterline

[Optical studies](docs/optics.jpg) · [Regional RGB measurements](docs/regions.csv) · [Pool floor](docs/caustics.mp4) · [Wall](docs/waterline.mp4) · [Occlusion test](docs/aperture.jpg)

Open `?camera=sunpatch` in the occupied pool. The floor shader samples 16 directions across the solar disk against the same shadow map as the room. The occlusion test temporarily blocks the opening from outside, then restores it. It holds the indirect bake fixed. The regional comparison uses crops defined on a 480 × 270 grid.

```sh
python3 compare_regions.py iterations/current iterations/baseline
python3 lighting_report.py iterations/current iterations/baseline
OCCLUSION=1 node capture-local.cjs index.html iterations/check
python3 verify_aperture.py iterations/check
WATERLINE=sunpatch WIDTH=960 node capture-local.cjs index.html iterations/floor
WATERLINE=1 WIDTH=960 node capture-local.cjs index.html iterations/wall
```

For a single reference render with no map replacement, set JOB_ID from the submit response.

```sh
python3 gpu_step.py submit-bake --study sunpatch
python3 gpu_step.py poll-bake --study sunpatch --job "$JOB_ID" --wait 700
```

### Historical 23-view results for bake 76535f4e

Across 23 matched poses the mean display luma error fell from 19.15 to 16.58. With the reference display curve it was 18.34. Fourteen views improved. Nine regressed, with the largest increase at the reeded glass (+0.815). The [waterline comparison](docs/refraction.jpg) shows the near T marking recovered by extending the lower frustum of the transmission camera. The camera keeps the original horizontal projection and varies its vertical coverage continuously with pitch. Its buffer remains the size of the drawing buffer. This can soften distant details. WebGL computes unpolarized Fresnel exactly on the pool surface while the current CUDA reference uses Schlick. The refracted floor in the browser has finer, higher-frequency highlights than the reference.

In the [blocker test](docs/focus.csv), the count of pixels with a focusing contribution above 10 dropped from 61,269 to zero and recovered to 61,269. The [shaft region](docs/aperture.csv) retained a residual volume contribution of 5.22 with the window blocked, down from 51.11.

Run `python3 verify_waterline.py iterations/wall` after the 960 × 540 waterline recording. The test tracks a broad dark strip between two brighter neighbours in the lower left. On the pre-extension recording the maximum contrast was −1.63. With extended coverage the minimum was 22.50 across all 144 frames. Inspect the horizontal bar separately in the video. The test only measures the stem.


### Shower opening and metal reflections

[Three views](docs/edge-light.jpg) · [Incremental errors](docs/edge-metrics.csv) · [Shower cover](docs/shower-cover.jpg) · [Cover metrics](docs/shower-cover.csv)

The incremental comparison and regions-edge.csv use the extended refraction build as their baseline. The historical lighting-23.csv keeps its original baseline. The earlier motion clips predate the reflection update.

The shower projects a 48-sample solar disk at the roof plane. This approximates penumbra width for the slot. Other blockers may be at a different distance. The metal reflections use room bounds and a parabolic hall roof to correct the cube lookup. The capture still approximates small nearby occluders. Endpoint probes stay cached during normal play.

Run the test at the default 960 × 540. It covers the slot from outside, refreshes the directional shadows and room probes, and removes the cover. Indirect maps remain fixed. Each test region must recover within one luma unit.

```sh
OCCLUSION=roof node capture-local.cjs index.html iterations/roof
python3 verify_shower.py iterations/roof
```


### Two-interface privacy glass

[Four views](docs/glass-study.jpg) · [Front and back in motion](docs/glass.mp4) · [Rib pitch](docs/glass-pitch.csv)

The additional RTX 5090 renders are ribSide (a49982db), ribBack (ec5c1563) and ribNear (2074984b), each 960 × 540 with 160 samples per pixel. The side render initially included 1986 lightmaps. Only its HDR camera result was used. Single-study jobs now skip other eras. That comparison used the four indirect maps from 76535f4e.

Across 26 poses, mean luma error fell from 17.04 to 15.98. The reference display curve yielded 17.93. The local screen capture is static per era, with parallax estimated from the changing room bounds. It cannot recover every occlusion near the hooks or moving objects. The oblique view still has a bright reflection near the left frame. The reported pitch is a local screen-space period measured on the front view, not a physical pitch for every angle.

```sh
GLASS=baseline node capture-local.cjs previous.html iterations/baseline
python3 verify_glass.py iterations/current iterations/baseline
GLASS=movie node capture-local.cjs index.html iterations/glass
ffmpeg -framerate 24 -i iterations/glass/front%03d.png -framerate 24 -i iterations/glass/back%03d.png -filter_complex vstack=inputs=2 -c:v libx264 -crf 16 -pix_fmt yuv420p -movflags +faststart docs/glass.mp4
```

The baseline command adds the three new poses to an existing 23-view capture folder.

### Rescue hardware and rainwater, bake 687dd9f7

[Rescue ring](docs/rescue-study.jpg) · [Age progression](docs/rescue-ages.jpg) · [Rainwater](docs/rainfall-study.jpg) · [Reflection response](docs/film-reflection.csv)

[Archived metrics](docs/lighting-rescue.csv) · [Regions](docs/regions-rescue.csv)

The 27 matched views include 21 studies and six main views. The previous browser build was replayed at the new rescue pose. Both builds were evaluated against the same new CUDA reference. Display luma error fell from 16.08 to 15.04 over 27 views. Twenty improved and seven regressed. The largest regression was ribSide (+0.716). The alternate reference display measured 16.79. The new geometry and atlas layout affect both the reference and the indirect maps. These comparisons include changes to the model as well as to the lighting.

The two rescue rings share vertices geometrically across colour boundaries and use one continuous lightmap chart per ring. The geometry check samples bracket vertices against the analytic foam torus during a 100 mm lift and 200 mm pull. It allows 1 mm for contact, with 0.6 mm of overlap measured. It does not simulate rope motion. The ray tracer sees the modelled lines and solid material colours. Small braid relief and abrasion are browser details.

Rainwater uses a separate reflected pass and a single coloured transmission term. The 48-direction shadow samples use the north facade or vault distance for a basin receiver. The window test retains the static indirect maps. At the three selected patches it compares the reflection switch with volumetrics off and counts pixels that brighten by over 25 display levels. These counts returned to their starting values after uncovering the windows. The right patch has substantial residual illumination.

The impact and transition clips were recorded with this bake. The waterline, glass and underwater clips are from earlier iterations.

```sh
node verify_rescue.mjs
RESCUE=baseline node capture-local.cjs previous.html iterations/baseline
RESCUE=1 node capture-local.cjs index.html iterations/ages
python3 compare_views.py iterations/current iterations/baseline
python3 compare_regions.py iterations/current iterations/baseline
python3 lighting_report.py iterations/current iterations/baseline iterations/ages
```

The baseline command adds the rescue pose to the previous 26 captures.

### Window debris and radiator, bake 3dd48d37

[Matched view](docs/litter.jpg) · [Low camera pass](docs/litter.mp4) · [Reflection check](docs/litter-walk.jpg) · [All poses](docs/lighting.csv) · [Regions](docs/regions.csv)

Wind entering the north windows can carry leaves into sheltered pockets around the radiator and bench feet. This distribution is procedural. Folded birch leaves, glass fragments and plaster chips settle against the local slab or basin slope with a 0.25 mm rendering clearance. The test checks the lowest vertex of each of 715 pieces. It does not simulate stacking. Instance transforms now locate material shading in world space. Rust varies with paint failure and moisture at individual radiator joints.

The six-second inspection moves from x 8.97 to 10.45 at z 2.06, aiming at (9.88, 0.37, 1.21). Switching off planar reflections changed 5,185 pixels by over five luma levels. Restoring them reproduced the initial frame. The switch affects the full pass, so this does not isolate glass.

Against the same new 5090 frames, display luma MAE across 27 poses fell from 15.05 to 14.73. Twenty improved and seven regressed. The window view went from 20.322 to 14.692. Regional RGB MAE fell from 23.194 to 18.629 on the radiator, 22.045 to 13.872 on the walkway and 22.678 to 15.896 on the tin. The [reverse glass view](docs/glass.jpg) regressed from 9.604 to 9.915. The comparison includes geometry and indirect lighting changes.

```sh
node verify_windfall.mjs
LITTER=1 node capture-local.cjs index.html iterations/litterCheck
python3 verify_litter.py iterations/litterCheck
LITTER=movie node capture-local.cjs index.html iterations/litterMovie
```

### Lane ropes after abandonment

[12-second fixed view](docs/lanes.mp4) · [Four stages](docs/lanes.jpg) · [Matched captures](docs/lanes.csv)

Five cables carry the same 505 floats through both eras. Their ends release at staggered times, each cable parts between two floats and the two strands drift apart. The water shader and rope geometry share the same basin level. The geometry spends a fixed length on each bend and follows the floor profile as the water falls. The pump wakes fade out and straight lane ripples weaken as the lines come loose.

This is a reversible procedural model with authored joint failures. It does not solve fluid forces or collisions between floats. The export expands both endpoint poses with separate state flags. Intermediate poses use interpolated lighting.

```sh
node verify_lanes.mjs
LANES=288 WIDTH=800 node capture-local.cjs index.html iterations/lanesFinal
ffmpeg -framerate 24 -i iterations/lanesFinal/%04d.png -pix_fmt yuv420p -crf 17 docs/lanes.mp4
```

[RTX 5090 comparisons](docs/lanes-truth.jpg) use bake dea9269d for both builds. Across 27 views, display luma MAE fell from 15.25 to 14.82. Sixteen improved and eleven regressed. The drain view improved from 18.56 to 12.48 and the locker silhouette regressed from 15.72 to 16.37. The older transition clip predates the cable motion.

### Changing room, roof and shaft lighting, bake 1f27bed0

[Room comparisons](docs/annex.jpg) · [Column and regressions](docs/annex-checks.jpg) · [27 poses](docs/annex.csv) · [Roof cover](docs/shower-cover.jpg)

Each bevel now takes a strip of its own face chart. Across 20 large annex surfaces the planar regions occupy 94.2% of face UV area, previously 11.1%. The seven north pier shafts have separate width allowances to resolve the wall junction. The planar areas are UV measurements, not estimates of visible image quality.

The slab dimensions define the boundaries for both moisture ingress and sunlight. Receivers outside the projected solar disc at both slots reject direct sun, while the shadow map handles partial coverage. The rear seam measured 52.76 instead of 248.69 at the fixed frame pose. The cover test refreshes reflection probes but leaves baked indirect light intact. The side-light patch went from 201.57 to 104.38 and returned to 201.57.

Both WebGL versions were compared with the same CUDA frames. The previous version used the lane bake. Mean absolute luma error fell from 14.82 to 14.35. Twenty-three poses improved. Four regressed, with the largest increase at the rescue ring (+0.169). The error includes model and display differences. The earlier videos use older lighting.

```sh
node verify_box_uv.mjs
python3 verify_joint.py iterations/reveal iterations/lanesTruth
python3 compare_views.py iterations/reveal iterations/lanesTruth docs/annex.csv
python3 lighting_report.py iterations/reveal iterations/lanesTruth --annex
OCCLUSION=roof node capture-local.cjs index.html iterations/revealRoof
python3 verify_shower.py iterations/revealRoof
```


### Walking inspection, bake 9528e457

Select 巡查 01–07 in the camera menu. [Poses](src/inspection.js) supply the WebGL presets and CUDA export. Views 1–4 use the reported positions with reconstructed aim and field of view. Views 5–7 use estimated poses. Both renderers use the same reconstruction. The 1986 and ruin endpoints share [ceramic dimensions](src/ceramic.js), including 6 mm joints on the 400 mm grid and 4 mm joints on the 250 mm pool grid.

[Views 1–4](docs/walk-1-4.jpg) · [Views 5–7](docs/walk-5-7.jpg) · [Measurements](docs/walk.csv)

Run `WALKCHECK=1 node capture-local.cjs index.html iterations/walkNew` and repeat with the previous build into `iterations/walkOld`. Run `python walk_report.py` after collecting the full bake. Both builds are measured against the **new** CUDA geometry in 160×90 display luminance. Differences include framing of visible objects, shading and postprocessing. Dark area is the percentage of samples below 20/255. The historic reports above retain their original bake identifiers.

### Shower privacy glazing, bake 3d264d80

Select 巡查 02 · 淋浴窗. The outer shower sash has etched glass in both eras. The interior changing screen retains its vertical ribs. This followed the [separate room probes](docs/optics-glass.jpg) and [recessed wall backing](docs/optics-wash.jpg) tested with bake 40123c89. The 140 m sky dome now fits inside all three probe types' 200 m far clip.

[Clear, etched and path-traced](docs/frost.jpg) · [Approach in both eras](docs/frost-motion.mp4) · [27 matched views](docs/frost-metrics.csv)

The CUDA path samples two scattering cones for the rough pane and scatters primary sky rays during baking. WebGL integrates 20 directions around the current ray in a local cubemap. The sky and ground gains were fitted to the inspection view, so that view is a calibration result. WebGL adds pane-fixed grain and weathering beneath the horizontal seals. These details are absent from the path tracer. Reflections are approximate and far scenery is sampled from a single position per era.

Use FROST=movie or FROST=scrub with capture-local.cjs for the paired approach or a reversible time sweep. Run verify_frost.py with two WALKCHECK=1 capture directories (clear build first). The four pane interiors exclude metal bars. Mean absolute high-pass residual fell from 12.42 to 3.04 while the centre-right bar's mean peak edge contrast went from 129.24 to 130.05 at 960×540. Renderer noise contributes to the reference residual. The separate verify_split.mjs checks position and bake UV continuity at the partition.

### Shower fittings and privacy glazing, bake 5e651ad9

[Matched glass, perforated steel, enamel and side light](docs/fixture-shower.jpg) · [Nine inspection views](docs/fixture-walk.csv) · [Main views](docs/fixture-metrics.csv)

Use inspection views 08 and 09 for the perforated plate and handwheel. Run `node verify_spray.mjs` to test the bores, solid face and bell orientation. Set FITTINGS=1 for endpoint and midpoint captures. The reference includes the new hardware. The browser also models local scale and chipped enamel, and corrects the bell winding after export. The previous and current builds are compared against the same new reference.

### North window and moving pool caustics

[Still comparison](docs/solar.jpg) · [Six seconds, old above new](docs/solar-motion.mp4) · [27 views](docs/solar-metrics.csv) · [Frame changes](docs/solar-motion.csv)

The browser integrates the 5090 reference's 1.4° solar cone over the shadow map on a 384 × 192 grid at the moving mean water level. Each sample of the grid uses 128 directions approximated by offsets at the distance of the facade or vault. Snell refraction and convergence still follow the animated waves at each shaded point. The grid refreshes with shadow changes and water level changes. The depth map approximates occlusion and lacks CUDA's per-leaf transmission.

For motion checks, capture both builds with WATERLINE=sunpatch and run `python3 verify_solar.py OLD_DIR NEW_DIR`. Frame changes include wave motion as well as sampling noise. Run `verify_aperture.py` on an OCCLUSION=1 capture to verify that blocking the northern windows suppresses caustics and uncovering them restores the signal.

### Birch canopy and north glazing

[Matched views](docs/birch.jpg) · [Old above new](docs/birch-motion.mp4) · [27 views](docs/birch-metrics.csv)

The visible and shadow leaf vertices use the same gust field with the undeformed CUDA pose at 12 s. The shadow pass approximates per-layer transmission with a fixed sample per shadow texel and leaf card. North glass uses the shared export coefficients. This approximation does not extend to the skylight. Applying it to that glass also darkened the ruin compared with CUDA.

To isolate canopy changes, make temporary copies of two builds and insert `t=12.;` at the start of GLSL poolWaveH in both. Capture each with WINDCHECK=1, then pass both output directories to verify_canopy.py. The reported differences measure brightness changes in the lit patch with a frozen water surface. These offline captures refresh shadows every frame, unlike live play.
