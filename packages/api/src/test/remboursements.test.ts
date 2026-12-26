import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import jwt from 'jsonwebtoken';
import app from '../app';
import { User } from '../models/User';
import { Client } from '../models/Client';
import { Article } from '../models/Article';
import { DocumentModel } from '../models/Document';
import { env } from '../config/env';
import { mailService } from '../services/mail.service';

const createdFiles: string[] = [];

/** Texte écrit dans un PDF produit par pdfkit (flux compressés, texte en hexadécimal). */
function pdfText(buf: Buffer): string {
  const raw = buf.toString('latin1');
  const lines: string[] = [];
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content: string;
    try {
      content = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    for (const tj of content.matchAll(/\[(.*?)\]\s*TJ/g)) {
      lines.push([...tj[1].matchAll(/<([0-9a-fA-F]+)>/g)].map((h) => Buffer.from(h[1], 'hex').toString('latin1')).join(''));
    }
  }
  return lines.join('\n');
}

describe('Remboursements et fiche « Articles en boutique »', () => {
  let token: string;
  let clientId: string;

  const make = (barcode: string, status: string, extra: Record<string, unknown> = {}) =>
    Article.create({
      clientId,
      type: 'sac',
      brand: 'chanel',
      color: 'noir',
      publicPrice: 1000,
      clientPrice: 600,
      barcode,
      status,
      ...extra,
    });

  beforeEach(async () => {
    const admin = await User.create({
      email: 'admin_remb@test.com',
      passwordHash: 'hashed',
      role: 'admin',
      firstName: 'Admin',
      lastName: 'Test',
    });
    token = jwt.sign({ userId: admin._id, role: admin.role }, env.JWT_SECRET, { expiresIn: '1h' });
    const client = await Client.create({
      referenceNumber: 'TEST-REMB',
      firstName: 'Ariane',
      lastName: 'Test',
      phone: '0000000',
      email: 'ariane@test.com',
      cguAccepted: true,
    });
    clientId = client._id.toString();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    const docs = await DocumentModel.find({});
    for (const d of docs) createdFiles.push(path.join(__dirname, '../../', d.fileUrl));
    for (const f of createdFiles.splice(0)) if (fs.existsSync(f)) fs.unlinkSync(f);
  });

  const pay = () =>
    request(app)
      .post('/api/retrocessions/pay')
      .set('Authorization', `Bearer ${token}`)
      .send({ clientId, paymentMethod: 'cash' });

  it('ne rembourse pas deux fois les mêmes articles, même envoyés en même temps', async () => {
    await make('1000001', 'sold');
    await make('1000002', 'sold');

    const [a, b] = await Promise.all([pay(), pay()]);
    const statuses = [a.status, b.status].sort();
    expect(statuses[0]).toBe(200);
    expect([400, 409]).toContain(statuses[1]);

    expect(await DocumentModel.countDocuments({ type: 'retrocession' })).toBe(1);
    const arts = await Article.find({ clientId });
    expect(arts.every((x) => x.retrocessionPaid && x.retrocessionReceiptId)).toBe(true);

    const again = await pay();
    expect(again.status).toBe(400);
    expect(await DocumentModel.countDocuments({ type: 'retrocession' })).toBe(1);
  });

  it('crée la fiche avec seulement les articles encore en boutique', async () => {
    await make('2000001', 'on_sale');
    await make('2000002', 'deposited');
    await make('2000003', 'sold');
    await make('2000004', 'returned');

    const res = await request(app)
      .post(`/api/documents/generate/stock-list/${clientId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(res.status).toBe(201);
    expect(res.body.type).toBe('stock_list');

    const file = path.join(__dirname, '../../', res.body.fileUrl);
    const pdf = fs.readFileSync(file);
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    expect(res.body.fileUrl).not.toContain(clientId);

    // Ce que la déposante voit : ses articles en boutique et son gain, jamais le prix de vente ni de total.
    const text = pdfText(pdf);
    expect(text).toContain('Articles en boutique');
    expect(text).toContain('Ariane Test');
    expect(text).toContain('Gain (CHF)');
    expect(text).toContain('600.00');
    expect(text).toContain('2000001');
    expect(text).toContain('2000002');
    expect(text).not.toContain('2000003');
    expect(text).not.toContain('2000004');
    expect(text).not.toMatch(/prix/i);
    expect(text).not.toMatch(/total/i);
    expect(text).not.toContain('1000.00');
    expect(text).not.toContain("1'000.00");

    const { findArticlesInShop } = await import('../services/stockListPdf');
    const inShop = await findArticlesInShop(clientId);
    expect(inShop.map((x) => x.barcode).sort()).toEqual(['2000001', '2000002']);
  });

  it('envoie la fiche par email à la cliente et la note comme envoyée', async () => {
    await make('3000001', 'on_sale');
    const send = vi.spyOn(mailService, 'sendEmail').mockResolvedValue(true);

    const gen = await request(app)
      .post(`/api/documents/generate/stock-list/${clientId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    const res = await request(app)
      .post(`/api/documents/${gen.body._id}/send-email`)
      .set('Authorization', `Bearer ${token}`)
      .send({});

    expect(res.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0][0];
    expect(mail.to).toBe('ariane@test.com');
    expect(mail.subject).toBe('GM Boutique - Vos articles en boutique');
    expect(`${mail.text} ${mail.html}`).not.toMatch(/prix/i);
    expect(mail.attachments?.some((a: any) => String(a.filename).startsWith('Articles_en_boutique_'))).toBe(true);
    expect((await DocumentModel.findById(gen.body._id))?.sentByEmail).toBe(true);
  });

  it('refuse tout si une partie des articles affichés a déjà été remboursée ailleurs', async () => {
    const a1 = await make('4000001', 'sold');
    const a2 = await make('4000002', 'sold');

    // Remboursement de a1 depuis un autre écran.
    const first = await request(app)
      .post('/api/retrocessions/pay')
      .set('Authorization', `Bearer ${token}`)
      .send({ clientId, paymentMethod: 'cash', articleIds: [a1._id.toString()] });
    expect(first.status).toBe(200);

    // Fenêtre restée ouverte avec a1 et a2 : refusée, et a2 n'est pas touché.
    const stale = await request(app)
      .post('/api/retrocessions/pay')
      .set('Authorization', `Bearer ${token}`)
      .send({ clientId, paymentMethod: 'cash', articleIds: [a1._id.toString(), a2._id.toString()] });
    expect(stale.status).toBe(409);
    expect((await Article.findById(a2._id))?.retrocessionPaid).toBe(false);
    expect(await DocumentModel.countDocuments({ type: 'retrocession' })).toBe(1);

    // Toute la sélection déjà remboursée : refusée aussi.
    const again = await request(app)
      .post('/api/retrocessions/pay')
      .set('Authorization', `Bearer ${token}`)
      .send({ clientId, paymentMethod: 'cash', articleIds: [a1._id.toString()] });
    expect(again.status).toBe(400);
  });

  it('ne garde que la dernière fiche non envoyée (les fiches envoyées restent)', async () => {
    await make('5000001', 'on_sale');
    vi.spyOn(mailService, 'sendEmail').mockResolvedValue(true);
    const gen = () =>
      request(app).post(`/api/documents/generate/stock-list/${clientId}`).set('Authorization', `Bearer ${token}`).send({});

    const sent = await gen();
    await request(app).post(`/api/documents/${sent.body._id}/send-email`).set('Authorization', `Bearer ${token}`).send({});
    const old = await gen();
    const latest = await gen();

    const ids = (await DocumentModel.find({ type: 'stock_list' })).map((d) => d._id.toString()).sort();
    expect(ids).toEqual([sent.body._id, latest.body._id].sort());
    expect(fs.existsSync(path.join(__dirname, '../../', old.body.fileUrl))).toBe(false);
    expect(fs.existsSync(path.join(__dirname, '../../', latest.body.fileUrl))).toBe(true);
  });

  it('garde la date de vente quand on rembourse (« Vendu le » ne change pas)', async () => {
    const a = await make('6000001', 'sold');
    const soldAt = new Date('2026-11-24T10:00:00Z');
    await Article.collection.updateOne({ _id: a._id }, { $set: { updatedAt: soldAt } });

    const res = await request(app)
      .post('/api/retrocessions/pay')
      .set('Authorization', `Bearer ${token}`)
      .send({ clientId, paymentMethod: 'cash', articleIds: [a._id.toString()] });
    expect(res.status).toBe(200);

    const after = await Article.findById(a._id);
    expect(after?.retrocessionPaid).toBe(true);
    expect(after?.updatedAt?.toISOString()).toBe(soldAt.toISOString());
    expect(new Date(res.body.summary.items[0].saleDate).toISOString()).toBe(soldAt.toISOString());
  });

  it('refuse la fiche sans connexion', async () => {
    const res = await request(app).post(`/api/documents/generate/stock-list/${clientId}`).send({});
    expect(res.status).toBe(401);
  });
});
