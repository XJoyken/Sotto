import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  MAX_MATERIAL_FILES,
  MAX_MATERIAL_FILE_BYTES,
  MAX_MATERIAL_TOTAL_BYTES,
  MAX_PHOTO_EDGE,
  PHOTO_JPEG_QUALITY,
  MaterialPreparationError,
  downscalePhoto,
  materialPreviewPlaceholder,
  prepareMaterials,
} from "./materials"

type BitmapStub = {
  width: number
  height: number
  close: ReturnType<typeof vi.fn>
}

const originalToBlob = HTMLCanvasElement.prototype.toBlob
const originalCreateElement = document.createElement.bind(document)

let bitmap: BitmapStub
let createImageBitmapMock: ReturnType<typeof vi.fn>
let drawImage: ReturnType<typeof vi.fn>
let renderedCanvas: HTMLCanvasElement | null
let blobArgs: { type?: string; quality?: number } | null
let toBlobCallCount: number

function installImagePipeline(width = 4000, height = 3000) {
  bitmap = { width, height, close: vi.fn() }
  createImageBitmapMock = vi.fn().mockResolvedValue(bitmap)
  vi.stubGlobal("createImageBitmap", createImageBitmapMock)

  drawImage = vi.fn()
  renderedCanvas = null
  const createElement = originalCreateElement
  vi.spyOn(document, "createElement").mockImplementation(
    ((tagName: string, options?: ElementCreationOptions) => {
      const element = createElement(tagName, options)
      if (tagName === "canvas") {
        renderedCanvas = element as HTMLCanvasElement
      }
      return element
    }) as typeof document.createElement,
  )
  const context = { drawImage } as unknown as CanvasRenderingContext2D
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    (() => context) as unknown as typeof HTMLCanvasElement.prototype.getContext,
  )

  blobArgs = null
  toBlobCallCount = 0
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    writable: true,
    value: (
      callback: BlobCallback,
      type?: string,
      quality?: number,
    ) => {
      toBlobCallCount += 1
      blobArgs = { type, quality }
      callback(new Blob(["jpeg body"], { type: "image/jpeg" }))
    },
  })
}

function photoFile(
  name = "board.png",
  type = "image/png",
  size?: number,
): File {
  const file = new File(["photo body"], name, { type })
  if (size !== undefined) {
    Object.defineProperty(file, "size", { configurable: true, value: size })
  }
  return file
}

beforeEach(() => {
  installImagePipeline()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (originalToBlob === undefined) {
    delete (HTMLCanvasElement.prototype as { toBlob?: unknown }).toBlob
  } else {
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
      configurable: true,
      writable: true,
      value: originalToBlob,
    })
  }
})

describe("materialPreviewPlaceholder", () => {
  it("asks to wait while a generated preview is loading", () => {
    expect(materialPreviewPlaceholder(true, false)).toBe("Загружаем превью…")
  })

  it("reports no preview when the file has none or generation failed", () => {
    expect(materialPreviewPlaceholder(false, false)).toBe("Превью нет")
    expect(materialPreviewPlaceholder(true, true)).toBe("Превью нет")
  })
})

describe("prepareMaterials", () => {
  it("keeps supported document materials unchanged", async () => {
    const pdf = new File(["pdf body"], "лекция.pdf", { type: "application/pdf" })
    const notes = new File(["notes"], "конспект.md", { type: "text/markdown" })

    const prepared = await prepareMaterials([pdf, notes], [])

    expect(prepared).toEqual([pdf, notes])
    expect(createImageBitmapMock).not.toHaveBeenCalled()
  })

  it("rejects unsupported formats with a readable message", async () => {
    const unknown = new File(["data"], "archive.zip", {
      type: "application/zip",
    })

    await expect(prepareMaterials([unknown], [])).rejects.toThrow(
      MaterialPreparationError,
    )
    await expect(prepareMaterials([unknown], [])).rejects.toThrow(
      /archive\.zip.*PDF.*JPEG.*GIF/s,
    )
  })

  it("rejects more than ten files per session", async () => {
    const files = Array.from(
      { length: MAX_MATERIAL_FILES },
      (_, index) => new File(["x"], `file-${index}.txt`),
    )
    const existing = [{ size: 10 }]

    await expect(prepareMaterials(files, existing)).rejects.toThrow(
      /не больше 10 файлов/i,
    )
  })

  it("rejects a file larger than 50 MB", async () => {
    const huge = new File(["x"], "huge.pdf", { type: "application/pdf" })
    Object.defineProperty(huge, "size", {
      configurable: true,
      value: MAX_MATERIAL_FILE_BYTES + 1,
    })

    await expect(prepareMaterials([huge], [])).rejects.toThrow(/huge\.pdf.*50 МБ/)
  })

  it("rejects a session larger than 150 MB after photos are prepared", async () => {
    const existing = [{ size: MAX_MATERIAL_TOTAL_BYTES }]
    const photo = photoFile()

    await expect(prepareMaterials([photo], existing)).rejects.toThrow(
      /150 МБ/,
    )
  })
})

describe("downscalePhoto", () => {
  it("scales the long side to 1920px and re-encodes to JPEG at quality 0.85", async () => {
    const source = photoFile("доска.png")

    const prepared = await downscalePhoto(source)

    expect(createImageBitmapMock).toHaveBeenCalledWith(source, {
      imageOrientation: "from-image",
    })
    expect(renderedCanvas?.width).toBe(MAX_PHOTO_EDGE)
    expect(renderedCanvas?.height).toBe(1440)
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 1920, 1440)
    expect(blobArgs).toEqual({
      type: "image/jpeg",
      quality: PHOTO_JPEG_QUALITY,
    })
    expect(prepared.name).toBe("доска.jpg")
    expect(prepared.type).toBe("image/jpeg")
    expect(bitmap.close).toHaveBeenCalledTimes(1)
  })

  it("does not upscale a photo that fits in 1920px", async () => {
    installImagePipeline(800, 600)
    const source = photoFile("small.png")

    const prepared = await downscalePhoto(source)

    expect(renderedCanvas?.width).toBe(800)
    expect(renderedCanvas?.height).toBe(600)
    expect(prepared.name).toBe("small.jpg")
  })

  it("turns a GIF into one JPEG frame", async () => {
    installImagePipeline(640, 480)
    const source = photoFile("анимация.gif", "image/gif")

    const prepared = await downscalePhoto(source)

    expect(createImageBitmapMock).toHaveBeenCalledWith(source, {
      imageOrientation: "from-image",
    })
    expect(toBlobCallCount).toBe(1)
    expect(prepared.type).toBe("image/jpeg")
    expect(prepared.name).toBe("анимация.jpg")
  })

  it("reports a readable error when the photo cannot be decoded", async () => {
    createImageBitmapMock.mockRejectedValue(new Error("decode failed"))
    const source = photoFile("broken.png")

    await expect(downscalePhoto(source)).rejects.toThrow(
      /Не удалось прочитать фото «broken\.png»/,
    )
  })
})
