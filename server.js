const express = require('express');
const crypto = require('crypto');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;

const ADMIN_SECRET_HASH = process.env.ADMIN_SECRET_HASH || '3b963d930a7f6c9a558e4c532888949a02a5c32d3b838e3d97c1522b3e302c78';
const DATABASE_URL = process.env.DATABASE_URL;

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

function toHash(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function generateUserId(secretKey) {
  if (!secretKey) return 'ID:guest';
  const hashed = toHash(secretKey);
  if (hashed === ADMIN_SECRET_HASH) return 'KANRININ';
  return 'ID:' + hashed.substring(0, 6);
}

// StreamableのURLから動画ID（末尾の英数字）だけを抜き出す関数
function extractStreamableId(url) {
  if (!url) return null;
  const match = url.match(/streamable\.com\/(?:e\/|o\/)?([a-zA-Z0-9]+)/);
  return match ? match[1] : null;
}

app.use(express.static('public'));
app.use(express.json());

// 管理人認証API
app.post('/api/verify-admin', (req, res) => {
  if (!req.body.secret) return res.status(401).json({ success: false });
  if (toHash(req.body.secret) === ADMIN_SECRET_HASH) {
    res.json({ success: true });
  } else {
    res.status(401).json({ success: false });
  }
});

// 1. 動画一覧取得（期限切れを自動削除して残りを返す）
app.get('/api/videos', async (req, res) => {
  try {
    const now = Date.now();
    await pool.query('DELETE FROM videos WHERE expires_at < $1', [now]);

    const result = await pool.query('SELECT * FROM videos ORDER BY id DESC');
    const formatted = result.rows.map(row => {
      const expiresAt = Number(row.expires_at);
      const remainingMs = expiresAt - now;
      const remainingHours = Math.max(1, Math.ceil(remainingMs / (1000 * 60 * 60)));

      return {
        id: Number(row.id),
        title: row.title,
        author: row.author,
        userId: row.user_id,
        description: row.description,
        videoId: row.video_id,
        remainingHours: remainingHours,
        createdAt: row.created_at,
        comments: row.comments || []
      };
    });
    res.json(formatted);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'データ取得エラー' });
  }
});

// 2. 新規動画投稿（サイト側でタイトル・作者・解説・公開期間を設定）
app.post('/api/videos', async (req, res) => {
  try {
    const videoId = extractStreamableId(req.body.videoUrl);
    if (!videoId) {
      return res.status(400).json({ error: '正しいStreamableのURLを入力してください（例: https://streamable.com）' });
    }

    const userId = generateUserId(req.body.userKey);
    const nowJST = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
    const now = Date.now();

    const allowedHours =;
    const parsedHours = Number(req.body.durationHours);
    const hours = allowedHours.includes(parsedHours) ? parsedHours : 48;
    const expiresAt = now + (hours * 60 * 60 * 1000);

    await pool.query(
      'INSERT INTO videos (id, title, author, user_id, description, video_id, expires_at, created_at, comments) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [
        now,
        req.body.title,
        req.body.author || 'ななしさん',
        userId,
        req.body.description,
        videoId,
        expiresAt,
        nowJST,
        JSON.stringify([])
      ]
    );

    res.json({ message: '投稿完了！' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: '投稿保存エラー' });
  }
});

// 3. コメント追加
app.post('/api/videos/:id/comments', async (req, res) => {
  try {
    const postId = Number(req.params.id);
    const result = await pool.query('SELECT comments FROM videos WHERE id = $1', [postId]);
    if (result.rows.length === 0) return res.status(404).json({ error: '動画が見つかりません' });

    const userId = generateUserId(req.body.userKey);
    const nowJST = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });

    const newComment = {
      id: Date.now(),
      author: req.body.author || 'ななしさん',
      userId: userId,
      text: req.body.text,
      createdAt: nowJST
    };

    const currentComments = result.rows[0].comments || [];
    const updatedComments = [...currentComments, newComment];

    await pool.query('UPDATE videos SET comments = $1 WHERE id = $2', [JSON.stringify(updatedComments), postId]);
    res.json({ message: 'コメント追加完了' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'コメント保存エラー' });
  }
});

// 4. 管理人専用の削除機能
app.delete('/api/videos/:id', async (req, res) => {
  try {
    const userId = generateUserId(req.body.userKey);
    if (userId !== 'KANRININ') return res.status(403).json({ error: '削除権限がありません' });

    const postId = Number(req.params.id);
    await pool.query('DELETE FROM videos WHERE id = $1', [postId]);
    res.json({ message: '削除完了' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: '削除エラー' });
  }
});

app.listen(PORT, () => {
  console.log(`動画サイトサーバー起動中: ポート ${PORT}`);
});
