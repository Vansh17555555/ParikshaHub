import { PDFDocument, StandardFonts } from 'pdf-lib';
import QRCode from 'qrcode';
import { env } from '../../shared/config';

export async function renderCard(c: { applicantId: string; name: string; centreName: string; shift: number; seatNo: number; version: number; token: string; photo: Buffer }) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const lines = [
    'Saptagiri State Recruitment Board - ADMIT CARD', `Roll: ${c.applicantId}   (version ${c.version})`,
    `Name: ${c.name}`, `Centre: ${c.centreName}`, `Shift: ${c.shift}   Seat: ${c.seatNo}`,
  ];
  lines.forEach((t, i) => page.drawText(t.replace(/[^\x20-\x7e]/g, '?'), { x: 20, y: 270 - i * 22, size: i ? 11 : 14, font }));
  page.drawImage(await doc.embedPng(c.photo), { x: 300, y: 130, width: 90, height: 110 });
  const qr = await QRCode.toBuffer(`${env('PUBLIC_URL', 'http://localhost:8080')}/verify?t=${c.token}`, { margin: 1 });
  page.drawImage(await doc.embedPng(qr), { x: 20, y: 20, width: 110, height: 110 });
  return Buffer.from(await doc.save());
}
