export interface InternalDrag {
  paths: string[];
  sourceDir: string;
}

let currentDrag: InternalDrag | null = null;

export function setInternalDrag(drag: InternalDrag | null): void {
  currentDrag = drag;
}

export function getInternalDrag(): InternalDrag | null {
  return currentDrag;
}
