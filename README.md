# Royal Bloom Hospital Studio Walkthrough

GitHub Pages package for the latest Studio walkthrough output created before the exterior shell study. The `index.html` is the self-contained interactive viewer. The matching GLB export and Blender project are included in `models/` as the model files.

## Deploy with GitHub Pages

1. Create a GitHub repository and upload the contents of this folder to its root.
2. In **Settings → Pages**, set **Build and deployment → Source** to **GitHub Actions**.
3. Push to the `main` branch. The workflow in `.github/workflows/deploy.yml` will publish the site.
4. Open the Pages URL shown in **Settings → Pages** after the workflow completes.

The viewer is a static page and includes its runtime/model data. VR/AR features may require HTTPS and a compatible browser/device.

## Modular Asset-Based 3D Architecture (Permanent Default)

The project uses a modular, manifest-driven GLB architecture governed by `blender/modular_scene_policy.json`:

- **Master manifest**: `models/scene.json` (persistent object IDs, room IDs, categories, transforms, parent links, attachment points, versions, SHA-256 hashes, constraints, and dependencies)
- **Permanent construction**: `models/construction/{walls,floors,ceilings,pillars}.glb`
- **Categorized attachments**: `models/attachments/{doors,windows,furniture,medical_equipment,counters,curtains,lighting,signage,wall_panels,skirting,decorative}/`
- **Shared libraries**: `models/materials/materials.json` and `models/textures/` (referenced via relative glTF URIs so textures are downloaded and cached once)
- **Pre-migration backup**: `backups/Royal Bloom Hospital - Studio.pre-modular.glb`
- **Asset management**: `scripts/scene_manager.mjs` (`validate`, `locate`, `room`, `category`, `dependents`, `visibility`, `material`, `transform`, `replace`, `touch`) and `scripts/build_modular_scene.mjs`

Single-object edits update only the affected asset or manifest entry without regenerating unrelated construction or attachments. The client-facing Three.js viewer (`public/viewer.js`) remains strictly read-only.

