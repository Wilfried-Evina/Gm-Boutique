import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';
import { ArticleStatus } from '@gm-boutique/shared';
import { Article } from '../models/Article';

/** Articles encore en boutique : tout sauf les vendus et les restitués. */
export const IN_SHOP_FILTER = { status: { $nin: [ArticleStatus.SOLD, ArticleStatus.RETURNED] } };

interface StockClient {
  firstName: string;
  lastName: string;
  referenceNumber?: string;
}

interface StockArticle {
  barcode?: string;
  brand?: string;
  type?: string;
  color?: string;
  size?: string;
  createdAt?: Date;
  clientPrice?: number;
}

const LOGO = path.join(__dirname, '../../assets/logo.png');

const num = (n?: number) =>
  (n ?? 0).toLocaleString('de-CH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/’/g, "'");
const date = (d?: Date) => (d ? new Intl.DateTimeFormat('fr-CH').format(new Date(d)) : '');
const words = (s?: string) => (s ?? '').trim().replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
const cap = (s?: string) => {
  const t = (s ?? '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
};

/** Articles encore en boutique d'une déposante, du plus ancien dépôt au plus récent. */
export async function findArticlesInShop(clientId: string) {
  return Article.find({ clientId, ...IN_SHOP_FILTER }).sort({ createdAt: 1 });
}

/**
 * Fiche « Articles en boutique », remise à la déposante : seulement ce qui reste en boutique,
 * avec ce qu'elle touchera pour chaque article (baisses de prix comprises).
 * Jamais le prix de vente ni de total : la déposante ne doit pas voir le prix de vente.
 */
export function generateStockListPDFBuffer(client: StockClient, articles: StockArticle[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const L = 48;
      const W = 595.28 - 96;
      const BOTTOM = 841.89 - 70;

      const header = () => {
        if (fs.existsSync(LOGO)) doc.image(LOGO, L, 40, { width: 46 });
        doc.font('Helvetica-Bold').fontSize(18).fillColor('#000').text('Articles en boutique', L + 60, 46);
        doc.font('Helvetica').fontSize(10).fillColor('#66645f').text(`GM Boutique · fiche du ${date(new Date())}`, L + 60, 70);
        doc.moveTo(L, 100).lineTo(L + W, 100).lineWidth(0.6).strokeColor('#d9d6cf').stroke();
      };
      header();

      doc.font('Helvetica-Bold').fontSize(13).fillColor('#000').text(`${client.firstName} ${client.lastName}`, L, 116);
      doc.font('Helvetica').fontSize(10).fillColor('#66645f').text(`Déposante n° ${client.referenceNumber ?? ''}`, L, 134);

      if (articles.length === 0) {
        doc.font('Helvetica').fontSize(10.5).fillColor('#000').text("Vous n'avez plus d'article en boutique.", L, 156);
      } else {
        doc.font('Helvetica').fontSize(10.5).fillColor('#000')
          .text('Voici vos articles encore en boutique, avec ce que vous toucherez pour chacun une fois vendu.', L, 156, { width: W });

        // 499 pt de large au total (A4 moins les marges).
        const cols = [
          { k: 'n', t: '', w: 20, a: 'left' },
          { k: 'code', t: 'Code', w: 56, a: 'left' },
          { k: 'art', t: 'Article', w: 190, a: 'left' },
          { k: 'det', t: 'Couleur, taille', w: 108, a: 'left' },
          { k: 'dep', t: 'Déposé le', w: 62, a: 'left' },
          { k: 'gain', t: 'Gain (CHF)', w: 63, a: 'right' },
        ] as const;

        // Largeur utile d'une case : un peu d'espace avant la colonne suivante.
        const cellW = (col: (typeof cols)[number]) => col.w - (col.k === 'n' ? 2 : col.a === 'right' ? 4 : 10);

        let y = 186;
        const head = () => {
          let x = L;
          doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#66645f');
          for (const col of cols) {
            doc.text(col.t, x, y, { width: cellW(col), align: col.a });
            x += col.w;
          }
          y += 14;
          doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.6).strokeColor('#000').stroke();
          y += 6;
        };
        head();

        articles.forEach((a, i) => {
          const row: Record<string, string> = {
            n: String(i + 1),
            code: a.barcode ?? '',
            art: [words(a.brand), cap(a.type)].filter(Boolean).join(', '),
            // Espace insécable : « T. 36 » ne se coupe jamais entre deux lignes.
            det: [cap(a.color), a.size ? `T.\u00a0${String(a.size).trim()}` : ''].filter(Boolean).join(', '),
            dep: date(a.createdAt),
            gain: num(a.clientPrice),
          };
          doc.font('Helvetica').fontSize(9);
          const h = Math.max(...cols.map((col) => doc.heightOfString(row[col.k], { width: cellW(col) }))) + 8;
          if (y + h > BOTTOM) {
            doc.addPage();
            header();
            y = 120;
            head();
          }
          let x = L;
          for (const col of cols) {
            doc
              .font(col.k === 'art' || col.k === 'gain' ? 'Helvetica-Bold' : 'Helvetica')
              .fontSize(9)
              .fillColor(col.k === 'n' ? '#66645f' : '#000')
              .text(row[col.k], x, y, { width: cellW(col), align: col.a });
            x += col.w;
          }
          y += h;
          doc.moveTo(L, y - 3).lineTo(L + W, y - 3).lineWidth(0.4).strokeColor('#e7e5e0').stroke();
        });
      }

      const range = doc.bufferedPageRange();
      for (let p = range.start; p < range.start + range.count; p++) {
        doc.switchToPage(p);
        // Le pied de page est sous la marge : sans ça, pdfkit ouvrirait une page de plus.
        doc.page.margins.bottom = 0;
        doc.font('Helvetica').fontSize(8).fillColor('#66645f').text(
          `GM Boutique, Avenue Pictet-de-Rochemont 3, 1207 Genève · page ${p + 1} / ${range.count}`,
          L,
          841.89 - 40,
          { width: W, align: 'center', lineBreak: false }
        );
      }
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}
