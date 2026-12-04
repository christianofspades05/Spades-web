import { describe, expect, it } from 'vitest'
import {
  createFitUploadUrlsSchema,
  feetInchesToCm,
  formatHeight,
  submitFitUploadSchema,
} from './community-fit-upload'

const valid = {
  productId: '7db42714-0a93-4950-a758-30321c9e4812',
  paths: ['raw/0b0c1d2e-3f40-4152-8637-48495a5b6c7d.jpg'],
  sizeWorn: 'L',
  fitFeedback: 'true_to_size',
  heightCm: 170,
  email: 'Fan@Example.com ',
  consent: true,
}

describe('submitFitUploadSchema', () => {
  it('accepts a complete upload and normalizes email + handle', () => {
    const parsed = submitFitUploadSchema.parse({
      ...valid,
      handle: '@Raffy_Carps',
    })
    expect(parsed.email).toBe('fan@example.com')
    expect(parsed.handle).toBe('raffy_carps')
  })

  it('requires consent, size, fit and height', () => {
    expect(
      submitFitUploadSchema.safeParse({ ...valid, consent: false }).success,
    ).toBe(false)
    expect(
      submitFitUploadSchema.safeParse({ ...valid, sizeWorn: '' }).success,
    ).toBe(false)
    expect(
      submitFitUploadSchema.safeParse({ ...valid, fitFeedback: 'meh' }).success,
    ).toBe(false)
    expect(
      submitFitUploadSchema.safeParse({ ...valid, heightCm: Number.NaN })
        .success,
    ).toBe(false)
  })

  it('only accepts storage paths this flow issued, max 3', () => {
    for (const path of [
      'processed/x.webp',
      '../raw/a.jpg',
      'raw/abc.jpg',
      'raw/0b0c1d2e-3f40-4152-8637-48495a5b6c7d.exe',
    ]) {
      expect(
        submitFitUploadSchema.safeParse({ ...valid, paths: [path] }).success,
      ).toBe(false)
    }
    expect(
      submitFitUploadSchema.safeParse({
        ...valid,
        paths: Array(4).fill(valid.paths[0]),
      }).success,
    ).toBe(false)
  })

  it('caps the caption at 150 characters', () => {
    expect(
      submitFitUploadSchema.safeParse({ ...valid, caption: 'x'.repeat(151) })
        .success,
    ).toBe(false)
  })
})

describe('createFitUploadUrlsSchema', () => {
  it('rejects files over 10MB and non-image types', () => {
    const productId = valid.productId
    expect(
      createFitUploadUrlsSchema.safeParse({
        productId,
        files: [
          { name: 'a.jpg', type: 'image/jpeg', size: 10 * 1024 * 1024 + 1 },
        ],
      }).success,
    ).toBe(false)
    expect(
      createFitUploadUrlsSchema.safeParse({
        productId,
        files: [{ name: 'a.gif', type: 'image/gif', size: 100 }],
      }).success,
    ).toBe(false)
  })
})

describe('height helpers', () => {
  it('converts between cm and feet/inches', () => {
    expect(feetInchesToCm(5, 7)).toBe(170)
    expect(formatHeight(170)).toBe(`5'7"`)
    expect(formatHeight(183)).toBe(`6'0"`)
  })
})
