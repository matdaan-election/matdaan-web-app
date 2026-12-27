import {isDeepStrictEqual} from 'node:util';
import {assignedFields} from './survey-fields.js';
import {Router} from 'express';
import {z} from 'zod';
import {Part, Survey, SurveyEntry, Voter} from './models.js';
import {partFilter} from './security.js';

const voterId = z.string().regex(/^[a-f0-9]{24}$/);
function answerSchema(field) {
  switch(field.type) {
    case 'checkbox': return z.literal(true);
    case 'date': return z.iso.date();
    case 'tel': return z.string().trim().regex(/^\+?[0-9 ()-]{6,20}$/);
    case 'select': return z.enum(field.options);
    default: return z.string().trim().min(1).max(field.type==='textarea'?1000:160);
  }
}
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
  router.get('/voters/:id/survey', async (req, res) => {
    const scope=res.locals.surveyScope;
    const fields=assignedFields(req.account);
    const [entries,legacy]=await Promise.all([
      SurveyEntry.find(scope).select('answers created_at -_id').sort({created_at:-1}).limit(10).lean(),
      Survey.findOne(scope).select('answers updated_at -_id').lean()
    ]);
    if(legacy)entries.push({answers:legacy.answers,created_at:legacy.updated_at});
    const visible=entries.filter(entry=>!Object.keys(entry.answers??{}).length ||
      fields.some(f=>entry.answers[f.name]!==undefined && entry.answers[f.name]!==false));
    const history=visible.map(entry=>({created_at:entry.created_at,
      answers:Object.fromEntries(fields.filter(f=>entry.answers?.[f.name]!==undefined && entry.answers[f.name]!==false)
        .map(f=>[f.name,entry.answers[f.name]]))}));
    res.json({fields,history});
  });
  router.post('/voters/:id/survey', async (req, res) => {
    const fields=assignedFields(req.account);
    const answers=z.strictObject(Object.fromEntries(fields.map(f=>[f.name,answerSchema(f).optional()])));
    const input=z.strictObject({submission_id:z.uuid(),voluntary:z.literal(true),answers}).parse(req.body);
    const scope=res.locals.surveyScope;
    try {
      await SurveyEntry.create({...scope,...input});
      res.status(201).json({saved:true});
    } catch(error) {
      if(error.code!==11000)throw error;
      const prior=await SurveyEntry.findOne({...scope,submission_id:input.submission_id}).select('answers').lean();
      if(!prior || !isDeepStrictEqual(prior.answers??{},input.answers))return res.status(409).json({error:'different_submission'});
      res.json({saved:true});
    }
  });
  return router;
}
