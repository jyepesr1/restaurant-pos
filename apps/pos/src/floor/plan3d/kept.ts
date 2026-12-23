import type { RoomScene } from './scene'

// The 3D scene outlives the screen that shows it (ADR-025): a waiter goes from the «Salón» to an
// order and back all day, and preparing the graphics chip each time would show the 2D plan first
// and then change it under their finger. One scene is kept, with its canvas; the screen borrows it.

export interface Drawing {
  canvas: HTMLCanvasElement
  scene: RoomScene
  /** Whether a frame was already timed: the first one decides if this device stays in 3D. */
  timed: boolean
}

let idle: Drawing | null = null
/** This device cannot draw in 3D (or is too slow): not tried again until the page reloads. */
let unable = false
const listeners = new Set<() => void>()

export const cannotDraw3D = () => unable
export function giveUp3D() {
  unable = true
  for (const l of listeners) l()
}
export function watchCannotDraw3D(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The scene left by the previous screen, ready to draw at once; null if there is none. */
export function takeKept(): Drawing | null {
  const kept = idle
  idle = null
  if (!kept?.scene.lost) return kept
  kept.scene.dispose()
  return null
}

/** Leaves the scene for the next screen (or closes it, if it is of no more use). */
export function giveBack(drawing: Drawing) {
  drawing.canvas.remove()
  if (idle || unable || drawing.scene.lost) drawing.scene.dispose()
  else idle = drawing
}

/**
 * A new scene. Three.js comes in a file of its own, asked for here. It rejects if the file does
 * not arrive; if the device cannot draw, it resolves to null and is remembered.
 */
export async function makeDrawing(evenIfSlow: boolean): Promise<Drawing | null> {
  const { RoomScene } = await import('./scene')
  const canvas = document.createElement('canvas')
  canvas.className = 'block size-full'
  try {
    return { canvas, scene: new RoomScene(canvas, { evenIfSlow }), timed: false }
  } catch {
    giveUp3D()
    return null
  }
}
