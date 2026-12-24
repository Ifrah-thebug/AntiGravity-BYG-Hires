/** Admin: permanently delete a talent profile. */
const express = require('express');
const { requireAdmin } = require('../middleware/requireAdmin');
const { checkDelete, deleteTalent } = require('../services/deleteTalentService');

const router = express.Router();
router.use(requireAdmin);

const wrap = (fn) => async (req, res) => {
  try {
    if (!/^[\w-]{1,64}$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid profile.' });
    return res.json(await fn(req));
  } catch (err) {
    if (!err.status) console.error('[admin-talents]', err.message);
    return res.status(err.status || 500).json({
      error: err.status ? err.message : 'Could not finish deleting this profile. Please try again.',
      code: err.code,
      blockers: err.blockers,
    });
  }
};

router.get('/:id/delete-check', wrap((req) => checkDelete(req.params.id)));
router.delete('/:id', wrap((req) => deleteTalent(req.params.id, { confirm: req.body?.confirm, actorEmail: req.adminUser?.email || null })));

module.exports = router;
