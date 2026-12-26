import {Router} from 'express';
import {z} from 'zod';
import {Part, Survey, Voter} from './models.js';
import {partFilter} from './security.js';

const voterId = z.string().regex(/^[a-f0-9]{24}$/);
const answers = z.strictObject({
  reported_shifted: z.boolean(),
  reported_deceased: z.boolean(),
  slip_printed: z.boolean()
});
const update = z.strictObject({voluntary: z.literal(true), revision: z.int().nonnegative(), answers});
const empty = {reported_shifted: false, reported_deceased: false, slip_printed: false};

export function surveyRoutes() {
  const router = Router();
  router.use('/voters/:id/survey', async (req, res, next) => {
    if (req.account.survey_enabled !== true) return res.status(403).json({error: 'surveys_disabled'});
    if (req.query.client !== String(req.account._id)) return res.status(403).json({error: 'client_changed'});
    const id = voterId.parse(req.params.id);
    const voter = await Voter.findById(id).select('part_id import_id epic_no').lean();
    const part = voter && await Part.exists({
      $and: [partFilter(req.account), {_id: voter.part_id, active_import_id: voter.import_id}]
    });
    if (!part) return res.status(404).json({error: 'voter_unavailable'});
    res.locals.surveyScope = {
      client_id: req.account._id,
      part_id: voter.part_id,
      voter_key: voter.epic_no ? 'epic:' + voter.epic_no : 'row:' + id
    };
    next();
  });
  router.get('/voters/:id/survey', async (_req, res) => {
    const survey = await Survey.findOne(res.locals.surveyScope).select('answers revision -_id').lean();
    res.json(survey || {revision: 0, answers: empty});
  });
  router.post('/voters/:id/survey', async (req, res) => {
    const input = update.parse(req.body);
    const scope = res.locals.surveyScope;
    const conflict = () => res.status(409).json({error: 'survey_changed'});
    if (input.revision === 0) {
      try { await Survey.create({...scope, revision: 1, voluntary: true, answers: input.answers}); }
      catch (error) { if (error.code === 11000) return conflict(); throw error; }
    } else {
      const result = await Survey.updateOne({...scope, revision: input.revision},
        {$set: {answers: input.answers, voluntary: true}, $inc: {revision: 1}}, {runValidators: true});
      if (!result.matchedCount) return conflict();
    }
    res.json({revision: input.revision + 1, answers: input.answers});
  });
  return router;
}
