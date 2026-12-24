import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

// Explicit MIME types via setHeaders for compatibility across Express versions
function setAssetHeaders(res, filePath) {
  if (filePath.endsWith('.glb')) {
    res.setHeader('Content-Type', 'model/gltf-binary');
  } else if (filePath.endsWith('.gltf')) {
    res.setHeader('Content-Type', 'model/gltf+json');
  } else if (filePath.endsWith('.wasm')) {
    res.setHeader('Content-Type', 'application/wasm');
  }
}

// Serve Three.js runtime modules and Draco glTF decoder directly from node_modules
app.use(
  '/vendor/three',
  express.static(path.join(__dirname, 'node_modules/three/build'), {
    maxAge: '1h',
    setHeaders: setAssetHeaders,
  }),
);
app.use(
  '/vendor/addons',
  express.static(path.join(__dirname, 'node_modules/three/examples/jsm'), {
    maxAge: '1h',
    setHeaders: setAssetHeaders,
  }),
);
app.use(
  '/vendor/draco',
  express.static(
    path.join(__dirname, 'node_modules/three/examples/jsm/libs/draco/gltf'),
    {
      maxAge: '1h',
      setHeaders: setAssetHeaders,
    },
  ),
);

// Serve the imported GLB model assets
app.use(
  '/models',
  express.static(path.join(__dirname, 'models'), {
    maxAge: '1h',
    setHeaders: setAssetHeaders,
  }),
);

// Serve static viewer files
app.use(express.static(path.join(__dirname, 'public')));

// Fallback to viewer entry page (Express 4 syntax)
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public/index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Royal Bloom Hospital Studio running on http://${HOST}:${PORT}`);
});
