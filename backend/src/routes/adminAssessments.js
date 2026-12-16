const express = require('express');
const { requireAdmin } = require('../middleware/requireAdmin');
const store = require('../services/skillAssessmentStore');

const router = express.Router();
router.use(requireAdmin);

/** Shape one attempt for the admin viewer: each question joined to its answer and grade. */
function toAdminAttempt(row) {
  const answers = row.answers || {};
  const graded = Object.fromEntries(
    (row.score_breakdown?.per_question || []).map((g) => [g.id, g])
  );
  return {
    id: row.id,
    skill: row.skill,
    status: row.status,
    total_score: row.total_score,
    feedback_summary: row.feedback_summary,
    dimensions: row.score_breakdown?.dimensions || {},
    started_at: row.started_at,
    expires_at: row.expires_at,
    submitted_at: row.submitted_at,
    items: (row.questions || []).map((q, i) => {
      const g = graded[q.id] || {};
      return {
        id: q.id,
        number: i + 1,
        type: q.type,
        prompt: q.prompt,
        answer: answers[q.id] ?? '',
        score: g.score ?? null,
        max_points: g.max_points ?? q.max_points ?? null,
        feedback: g.feedback || '',
      };
    }),
  };
}

/** GET /api/admin/assessments/summary → { scores: { [userId]: { [skill]: score } } } */
router.get('/summary', async (req, res) => {
  try {
    const scores = await store.getLatestScoresByUserAdmin();
    return res.json({ scores });
  } catch (err) {
    console.error('[admin/assessments/summary]', err?.message || err);
    return res.status(500).json({ error: 'Could not load assessment scores.' });
  }
});

/** GET /api/admin/assessments/user/:userId → every attempt with questions, answers and grades */
router.get('/user/:userId', async (req, res) => {
  try {
    const rows = await store.listAttemptsForUserAdmin(req.params.userId);
    return res.json({ attempts: rows.map(toAdminAttempt) });
  } catch (err) {
    console.error('[admin/assessments/user]', err?.message || err);
    return res.status(500).json({ error: 'Could not load assessments.' });
  }
});

module.exports = router;
