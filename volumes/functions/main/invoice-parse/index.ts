import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

const getQueryParam = (req: Request, key: string, fallback = '') => {
  const url = new URL(req.url)
  return url.searchParams.get(key) ?? fallback
}

const normalizeNumericString = (value: string) => {
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩'
  let out = value
    .replace(/[٠-٩]/g, (d) => String(arabicDigits.indexOf(d)))
    .replace(/[,،\s]/g, '')
    .replace(/[Oo]/g, '0')
    .replace(/[Il]/g, '1')
  const firstDot = out.indexOf('.')
  if (firstDot >= 0) {
    out = out.slice(0, firstDot + 1) + out.slice(firstDot + 1).replace(/\./g, '')
  }
  return out
}

const toNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim().length > 0) {
    const normalized = normalizeNumericString(value)
    const num = Number.parseFloat(normalized)
    return Number.isFinite(num) ? num : null
  }
  return null
}

const extractAmountNear = (text: string, keywords: string[]) => {
  const joined = keywords.join('|')
  const regex = new RegExp(`(?:${joined})[^\\d٠-٩]{0,20}([\\d٠-٩.,]+)`, 'i')
  const match = text.match(regex)
  if (!match) return null
  const raw = match[1] || ''
  const normalized = normalizeNumericString(raw)
  const num = Number.parseFloat(normalized)
  if (!Number.isFinite(num)) return null
  return { num, raw }
}

const fixDecimalFromRaw = (value: number, raw: string) => {
  const rawDigits = raw.replace(/[^\d٠-٩]/g, '')
  if (!rawDigits) return value
  const normalized = normalizeNumericString(rawDigits)
  if (!normalized || normalized.includes('.')) return value
  if (normalized.length >= 3) {
    const asNumber = Number.parseFloat(normalized)
    if (Number.isFinite(asNumber) && asNumber % 100 !== 0) {
      return Number((asNumber / 100).toFixed(2))
    }
  }
  return value
}

const bestScale = (value: number, target: number) => {
  const scales = [1, 10, 100, 1000]
  let best = 1
  let bestDiff = Math.abs(value - target)
  for (const s of scales) {
    const diff = Math.abs(value / s - target)
    if (diff < bestDiff) {
      bestDiff = diff
      best = s
    }
  }
  return best
}

const postProcessInvoice = (invoice: Record<string, unknown>, ocrText: string) => {
  const subtotal = toNumber(invoice.subtotal)
  const total = toNumber(invoice.total)
  const tax = toNumber(invoice.tax)
  const target = subtotal ?? total ?? null

  if (subtotal !== null) invoice.subtotal = subtotal
  if (total !== null) invoice.total = total
  if (tax !== null) invoice.tax = tax

  const items = Array.isArray(invoice.items) ? invoice.items : []
  const targetForItems = target ?? 0

  const fixedItems = items.map((item) => {
    if (!item || typeof item !== 'object') return item
    const entry = { ...item } as Record<string, unknown>
    const qty = toNumber(entry.quantity)
    const unit = toNumber(entry.unit_price)
    const itemTax = toNumber(entry.tax)
    const itemTotal = toNumber(entry.total)

    const scaleTarget = targetForItems > 0 ? targetForItems : null
    if (scaleTarget && unit !== null && unit >= 10000) {
      const scale = bestScale(unit, scaleTarget)
      entry.unit_price = unit / scale
    } else if (unit !== null) {
      entry.unit_price = unit
    }

    if (scaleTarget && itemTotal !== null && itemTotal >= 10000) {
      const scale = bestScale(itemTotal, scaleTarget)
      entry.total = itemTotal / scale
    } else if (itemTotal !== null) {
      entry.total = itemTotal
    }

    if (qty !== null && qty >= 1000) {
      entry.quantity = qty / 1000
    } else if (qty !== null) {
      entry.quantity = qty
    }

    if (itemTax !== null) entry.tax = itemTax
    return entry
  })

  invoice.items = fixedItems

  const totalHint = extractAmountNear(ocrText, ['المجموع', 'الإجمالي', 'الاجمالي', 'الصافي'])
  if (totalHint && total !== null) {
    invoice.total = fixDecimalFromRaw(total, totalHint.raw)
  }
  const taxHint = extractAmountNear(ocrText, ['القيمة المضافة', 'الضريبة', 'ضريبة'])
  if (taxHint && tax !== null) {
    invoice.tax = fixDecimalFromRaw(tax, taxHint.raw)
  }
  const subtotalHint = extractAmountNear(ocrText, ['الصافي', 'الإجمالي', 'الاجمالي'])
  if (subtotalHint && subtotal !== null) {
    invoice.subtotal = fixDecimalFromRaw(subtotal, subtotalHint.raw)
  }

  if (total !== null && subtotal !== null && tax === null) {
    const inferredTax = Number((total - subtotal).toFixed(2))
    if (Number.isFinite(inferredTax)) invoice.tax = inferredTax
  }

  if (!invoice.currency && /ريال|رس|sar/i.test(ocrText)) {
    invoice.currency = 'SAR'
  }

  return invoice
}

const buildOcrUrl = (req: Request) => {
  const base = Deno.env.get('OCR_URL') || 'http://host.docker.internal:8095/ocr'
  const url = new URL(base)
  const lang = getQueryParam(req, 'lang', 'ara+eng')
  const preprocess = getQueryParam(req, 'preprocess', '')
  const denoise = getQueryParam(req, 'denoise', '')
  const sharpen = getQueryParam(req, 'sharpen', '')
  const psm = getQueryParam(req, 'psm', '')
  const oem = getQueryParam(req, 'oem', '')

  if (lang) url.searchParams.set('lang', lang)
  if (preprocess) url.searchParams.set('preprocess', preprocess)
  if (denoise) url.searchParams.set('denoise', denoise)
  if (sharpen) url.searchParams.set('sharpen', sharpen)
  if (psm) url.searchParams.set('psm', psm)
  if (oem) url.searchParams.set('oem', oem)

  return url.toString()
}

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

const callOcr = async (req: Request, file: File) => {
  const ocrUrl = buildOcrUrl(req)
  const formData = new FormData()
  formData.append('file', file, file.name || 'upload')

  const response = await fetch(ocrUrl, {
    method: 'POST',
    body: formData
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`ocr_failed:${response.status}:${body}`)
  }

  return await response.text()
}

const callCloudVision = async (file: File) => {
  const apiKey = Deno.env.get('CLOUD_VISION_API_KEY') ?? ''
  if (!apiKey) {
    throw new Error('missing_cloud_vision_api_key')
  }

  const arrayBuffer = await file.arrayBuffer()
  const content = bytesToBase64(new Uint8Array(arrayBuffer))
  const payload = {
    requests: [
      {
        image: { content },
        features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
      },
    ],
  }

  const response = await fetch(
    `https://vision.googleapis.com/v1/images:annotate?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  )

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`cloud_vision_failed:${response.status}:${body}`)
  }

  const data = await response.json()
  const text =
    data?.responses?.[0]?.fullTextAnnotation?.text ||
    data?.responses?.[0]?.textAnnotations?.[0]?.description ||
    ''
  return text
}

const callGemini = async (ocrText: string) => {
  const apiKey =
    Deno.env.get('HR_DOCUMENTS_GEMINI_API_KEY') ??
    Deno.env.get('GEMINI_API_KEY') ??
    Deno.env.get('GOOGLE_API_KEY') ??
    ''
  const apiUrl =
    Deno.env.get('GEMINI_OPENAI_COMPAT_CHAT_URL') ??
    'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
  const model =
    Deno.env.get('HR_DOCUMENTS_GEMINI_MODEL') ??
    Deno.env.get('GEMINI_MODEL') ??
    'gemini-2.5-flash'

  if (!apiKey) {
    throw new Error('missing_gemini_api_key')
  }

  const systemPrompt = `You are an invoice parser.
Extract structured data from OCR text.
Return JSON only with this shape:
{
  "invoice_number": string|null,
  "invoice_date": string|null,
  "vendor_name": string|null,
  "vendor_tax_number": string|null,
  "customer_name": string|null,
  "currency": string|null,
  "subtotal": number|null,
  "tax": number|null,
  "total": number|null,
  "items": [
    {"description": string|null, "quantity": number|null, "unit_price": number|null, "tax": number|null, "total": number|null}
  ]
}
Use null when data is missing. Use numbers (not strings) for amounts.
If line items are noisy, try to infer items from lines containing product-like words and nearby numbers.`

  const payload = {
    model,
    temperature: 0,
    stream: false,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `OCR TEXT:\n${ocrText}` }
    ]
  }

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`gemini_failed:${response.status}:${body}`)
  }

  const data = await response.json()
  return data
}

const extractJson = (content: string | null | undefined) => {
  if (!content) return null
  const trimmed = content.trim()
  const fenced = trimmed.match(/```(?:json)?\\s*([\\s\\S]*?)\\s*```/i)
  const candidate = (fenced ? fenced[1] : trimmed).trim()

  const tryParse = (value: string) => {
    try {
      return JSON.parse(value)
    } catch {
      return null
    }
  }

  const direct = tryParse(candidate)
  if (direct) return direct

  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start >= 0 && end > start) {
    const sliced = candidate.slice(start, end + 1)
    return tryParse(sliced)
  }

  return null
}

const handler = async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }

  try {
    const contentType = req.headers.get('content-type') || ''
    if (!contentType.includes('multipart/form-data')) {
      return new Response(JSON.stringify({ ok: false, error: 'expected_multipart' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }

    const form = await req.formData()
    const file = form.get('file')
    if (!(file instanceof File)) {
      return new Response(JSON.stringify({ ok: false, error: 'missing_file' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }

    const ocrMode = getQueryParam(
      req,
      'ocr',
      Deno.env.get('CLOUD_VISION_API_KEY') ? 'vision' : 'local'
    )
    const ocrText =
      ocrMode === 'vision' ? await callCloudVision(file) : await callOcr(req, file)
    const geminiData = await callGemini(ocrText)
    const content = geminiData?.choices?.[0]?.message?.content
    const parsed = extractJson(content)
    if (!parsed) {
      throw new Error('gemini_invalid_json')
    }
    const shouldPostProcess =
      getQueryParam(req, 'postprocess', 'true').toLowerCase() !== 'false'
    const invoice = shouldPostProcess
      ? postProcessInvoice(parsed, ocrText)
      : parsed

    return new Response(
      JSON.stringify({
        ok: true,
        ocr_text: ocrText,
        invoice,
        model: geminiData?.model ?? null,
        usage: geminiData?.usage ?? null
      }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      }
    )
  } catch (error) {
    console.error('invoice_parse_error', error)
    const message = error instanceof Error ? error.message : 'internal_error'
    return new Response(JSON.stringify({ ok: false, error: message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }
}

if (import.meta.main) {
  serve(handler)
}

export default handler
