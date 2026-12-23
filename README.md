# Royal Bloom Hospital Studio Walkthrough

GitHub Pages package for the latest Studio walkthrough output created before the exterior shell study. The `index.html` is the self-contained interactive viewer. The matching GLB export and Blender project are included in `models/` as the model files.

## Deploy with GitHub Pages

1. Create a GitHub repository and upload the contents of this folder to its root.
2. In **Settings → Pages**, set **Build and deployment → Source** to **GitHub Actions**.
3. Push to the `main` branch. The workflow in `.github/workflows/deploy.yml` will publish the site.
4. Open the Pages URL shown in **Settings → Pages** after the workflow completes.

The viewer is a static page and includes its runtime/model data. VR/AR features may require HTTPS and a compatible browser/device.
