/** Exported context ABI shared by the WASM decoder and its JavaScript translation. */
export const memory: {readonly buffer: ArrayBuffer};
export function create_context(): number;
export function destroy_context(context: number): void;
export function supply_input(context: number, length: number): void;
export function get_next_output(context: number): number;
