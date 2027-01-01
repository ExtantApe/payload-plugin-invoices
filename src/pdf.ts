import { PDFDocument, StandardFonts } from 'pdf-lib'
import type { Endpoint } from 'payload'
import { addressKeys } from './types.js'

export async function renderInvoice(doc: Record<string, any>) {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const supported = new Set(font.getCharacterSet())
  let page = pdf.addPage([595, 842])
  let y = 794
  function row(value: string) {
    if (y < 48) { page = pdf.addPage([595, 842]); y = 794 }
    page.drawText(value, { x: 48, y, font, size: 11 })
    y -= 16
  }
  function write(value: unknown) {
    for (const paragraph of String(value ?? '').split(/\r\n?|\n/)) {
      let line = ''
      let width = 0
      for (const char of paragraph) {
        const printable = supported.has(char.codePointAt(0)!) ? char : '?'
        const advance = font.widthOfTextAtSize(printable, 11)
        if (width + advance > 499) { row(line); line = ''; width = 0 }
        line += printable
        width += advance
      }
      row(line)
    }
  }
  const money = (value: number) => (value / 10 ** doc.decimals).toFixed(doc.decimals) + ' ' + doc.currency
  write((doc.kind === 'credit-note' ? 'Credit note ' : 'Invoice ') + doc.number)
  write('Issued ' + doc.issuedAt)
  if (doc.dueAt) write('Due ' + doc.dueAt)
  if (doc.creditedNumber) write('Credits ' + doc.creditedNumber)
  for (const label of ['seller', 'buyer']) {
    write(label === 'seller' ? 'Seller' : 'Buyer')
    for (const key of addressKeys) if (doc[label]?.[key]) write(doc[label][key])
  }
  for (const line of doc.lines ?? [])
    write([line.description, line.sku, line.quantity + ' x ' + money(line.unitPrice), money(line.lineTotal)].filter(Boolean).join('   '))
  write('Net ' + money(doc.net))
  write('Tax (' + doc.taxRate + '%) ' + money(doc.tax))
  write('Total ' + money(doc.total))
  if (doc.notes) write(doc.notes)
  if (doc.footer) write(doc.footer)
  return pdf.save()
}
export function pdfEndpoint(collection: string): Endpoint {
  return { path: '/:id/pdf', method: 'get', handler: async req => {
    const missing = () => new Response(null, { status: 404, headers: { 'cache-control': 'private, no-store' } })
    const id = req.routeParams?.id
    if (!req.user || (typeof id !== 'string' && typeof id !== 'number')) return missing()
    let doc
    try {
      doc = await req.payload.findByID({ collection, id, req, user: req.user, overrideAccess: false, depth: 0 })
    } catch { return missing() }
    if (!doc) return missing()
    const filename = String(doc.number).replace(/[^A-Za-z0-9_-]/g, '_')
    return new Response(new Uint8Array(await renderInvoice(doc)), { headers: {
      'content-type': 'application/pdf', 'content-disposition': 'inline; filename="' + filename + '.pdf"',
      'cache-control': 'private, no-store',
    } })
  } }
}
