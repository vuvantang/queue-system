import type { TicketData } from '../services/ticket-render/types.js';

export const DEFAULT_TICKET_TEMPLATE = `#let d = json(bytes(sys.inputs.data))
#set page(width: 72mm, height: auto, margin: (x: 4mm, y: 5mm))
#set text(font: "Be Vietnam Pro", size: 11pt, lang: "vi")
#set align(center)

#if d.logo != none [
  #image(d.logo, width: 40%)
  #v(2mm)
]
#text(weight: "semibold", size: 12pt)[#d.org]
#v(3mm)
#text(size: 10pt)[SỐ THỨ TỰ]
#v(-1mm)
#text(weight: "extrabold", size: 48pt)[#d.ticket]
#v(1mm)
#text(weight: "bold", size: 14pt)[#d.service]
#v(3mm)
#text(size: 10pt)[#d.date #h(2mm) #d.time]
#v(1mm)
#text(weight: "medium")[Đang chờ: #d.waiting người]
#v(2mm)
#text(size: 10pt)[Vui lòng chờ gọi số]
`;

export const SAMPLE_TICKET_DATA: TicketData = {
  ticket: 'A042',
  service: 'Khám bệnh',
  area: 'Khu vực 1',
  org: 'Bệnh viện Đa khoa',
  date: '28/11/2026',
  time: '09:30',
  waiting: 5,
  logo: null,
};
