/**
 * `@react-three/fiber` bundles its own react-reconciler and re-exports the
 * FACTORY under a content-hashed, minified chunk name. The package ships no
 * `exports` map and no declaration for that chunk, so TypeScript cannot type it.
 *
 * The seam in `src/components/3d/r3fHostConfig.ts` imports that chunk to find the
 * factory BY BEHAVIOUR (call every export, keep the one that builds a reconciler)
 * so a bundler rename degrades to "still works" instead of a build break. The
 * module is therefore intentionally untyped: the shape is not known until runtime
 * and is validated there. See that file for the discovery and its non-vacuity
 * assertion.
 *
 * The wildcard covers every content-hashed chunk, so bumping `@react-three/fiber`
 * does not require editing this declaration.
 */
declare module '@react-three/fiber/dist/*';