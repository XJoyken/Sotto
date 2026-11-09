export type MaterialKind = "slides" | "photo"

export type MaterialFile = {
  id: string
  name: string
  size: number
  kind: MaterialKind
  mime: string
  chars: number
  has_preview?: boolean
}

export type MaterialsResponse = {
  files: MaterialFile[]
}

export const MAX_MATERIAL_FILES = 10
export const MAX_MATERIAL_FILE_BYTES = 50 * 1024 * 1024
export const MAX_MATERIAL_TOTAL_BYTES = 150 * 1024 * 1024
export const MAX_PHOTO_EDGE = 1920
export const PHOTO_JPEG_QUALITY = 0.85

export const MATERIAL_ACCEPT = [
  ".pdf",
  ".pptx",
  ".docx",
  ".txt",
  ".md",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
].join(",")

const MATERIAL_DOCUMENT_EXTENSIONS = new Set([".pdf", ".pptx", ".docx", ".txt", ".md"])
const PHOTO_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"])

export class MaterialPreparationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "MaterialPreparationError"
  }
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".")
  return dot === -1 ? "" : name.slice(dot).toLowerCase()
}

export function materialTypeLabel(name: string): string {
  const extension = extensionOf(name)
  return extension === "" ? "ФАЙЛ" : extension.slice(1).toUpperCase()
}

export function isPdfMaterial(file: MaterialFile): boolean {
  return file.mime === "application/pdf" || extensionOf(file.name) === ".pdf"
}

export function formatMaterialSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} КБ`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`
}

export function materialPreviewPlaceholder(
  hasPreview: boolean,
  previewFailed: boolean,
): string {
  return hasPreview && !previewFailed ? "Загружаем превью…" : "Превью нет"
}

export function isPhotoFile(file: File): boolean {
  return PHOTO_EXTENSIONS.has(extensionOf(file.name))
}

export function isSupportedMaterialFile(file: File): boolean {
  const extension = extensionOf(file.name)
  return MATERIAL_DOCUMENT_EXTENSIONS.has(extension) || PHOTO_EXTENSIONS.has(extension)
}

function photoName(name: string): string {
  const extension = extensionOf(name)
  if (extension === ".jpg" || extension === ".jpeg") {
    return name
  }
  return `${name.slice(0, name.length - extension.length)}.jpg`
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob === null) {
          reject(new MaterialPreparationError("Не удалось сжать фото."))
          return
        }
        resolve(blob)
      },
      "image/jpeg",
      PHOTO_JPEG_QUALITY,
    )
  })
}

export async function downscalePhoto(file: File): Promise<File> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" })
  } catch {
    throw new MaterialPreparationError(
      `Не удалось прочитать фото «${file.name}». Попробуйте другой файл.`,
    )
  }

  try {
    if (bitmap.width < 1 || bitmap.height < 1) {
      throw new MaterialPreparationError(
        `Не удалось прочитать фото «${file.name}». Попробуйте другой файл.`,
      )
    }
    const longest = Math.max(bitmap.width, bitmap.height)
    const scale = longest > MAX_PHOTO_EDGE ? MAX_PHOTO_EDGE / longest : 1
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))

    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext("2d")
    if (context === null) {
      throw new MaterialPreparationError("Не удалось сжать фото.")
    }
    context.drawImage(bitmap, 0, 0, width, height)
    const blob = await canvasToJpeg(canvas)
    return new File([blob], photoName(file.name), {
      type: "image/jpeg",
      lastModified: file.lastModified,
    })
  } finally {
    bitmap.close()
  }
}

function formatMegabytes(bytes: number): string {
  return `${bytes / (1024 * 1024)} МБ`
}

export async function prepareMaterials(
  files: File[],
  existing: Array<{ size: number }>,
): Promise<File[]> {
  if (files.length === 0) {
    return []
  }

  if (existing.length + files.length > MAX_MATERIAL_FILES) {
    throw new MaterialPreparationError(
      `На сессию можно загрузить не больше ${MAX_MATERIAL_FILES} файлов.`,
    )
  }

  for (const file of files) {
    if (!isSupportedMaterialFile(file)) {
      throw new MaterialPreparationError(
        `Формат «${file.name}» не поддерживается. Прикрепите PDF, PPTX, DOCX, TXT, MD или фото JPEG, PNG, WebP, GIF.`,
      )
    }
    if (file.size > MAX_MATERIAL_FILE_BYTES) {
      throw new MaterialPreparationError(
        `Файл «${file.name}» больше ${formatMegabytes(MAX_MATERIAL_FILE_BYTES)}.`,
      )
    }
  }

  const prepared: File[] = []
  for (const file of files) {
    const result = isPhotoFile(file) ? await downscalePhoto(file) : file
    if (result.size > MAX_MATERIAL_FILE_BYTES) {
      throw new MaterialPreparationError(
        `Файл «${result.name}» больше ${formatMegabytes(MAX_MATERIAL_FILE_BYTES)}.`,
      )
    }
    prepared.push(result)
  }

  const existingBytes = existing.reduce((total, file) => total + file.size, 0)
  const preparedBytes = prepared.reduce((total, file) => total + file.size, 0)
  if (existingBytes + preparedBytes > MAX_MATERIAL_TOTAL_BYTES) {
    throw new MaterialPreparationError(
      `Суммарный размер материалов больше ${formatMegabytes(MAX_MATERIAL_TOTAL_BYTES)}.`,
    )
  }

  return prepared
}
