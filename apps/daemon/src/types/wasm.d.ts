/** Bun `with { type: "file" }` imports of `.wasm` files evaluate to a readable path. */
declare module "*.wasm" {
  const path: string;
  export default path;
}
