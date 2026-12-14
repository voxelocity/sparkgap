# Third-party files

Used by the DeepCW receive decoder (`web/deepcw.js`, `web/deepcw-worker.js`). Both are MIT licensed and are shipped unmodified.

- `ort/`: [ONNX Runtime Web](https://www.npmjs.com/package/onnxruntime-web) 1.31.1 (`ort.wasm.bundle.min.mjs`, `ort-wasm-simd-threaded.mjs` and `ort-wasm-simd-threaded.wasm`), Copyright (c) Microsoft Corporation, MIT (`ort/LICENSE.txt`).
- `deepcw/`: the DeepCW narrow-band neural CW model (`model_narrow.onnx` and its metadata) from [e04/deepcw-engine](https://github.com/e04/deepcw-engine), Copyright (c) 2026 e04, MIT (`deepcw/LICENSE.txt`).
