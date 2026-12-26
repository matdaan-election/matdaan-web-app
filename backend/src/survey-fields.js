export const surveyFields = [
  {name:'reported_shifted', label:'Reported shifted / स्थान बदला', type:'checkbox'},
  {name:'reported_deceased', label:'Reported deceased / दिवंगत', type:'checkbox'},
  {name:'slip_printed', label:'Slip printed / पर्ची प्रिंट', type:'checkbox'},
  {name:'mobile', label:'Mobile number', type:'tel'},
  {name:'whatsapp', label:'WhatsApp number', type:'tel'},
  {name:'birth_date', label:'Date of birth', type:'date'},
  {name:'anniversary', label:'Anniversary', type:'date'},
  {name:'occupation', label:'Occupation', type:'text'},
  {name:'education', label:'Education', type:'text'},
  {name:'colony', label:'Society / Colony', type:'text'},
  {name:'notes', label:'Notes', type:'textarea'},
  {name:'support_status', label:'Voluntary support status', type:'select', options:['Supporter','Neutral','Opposed']},
  {name:'vip', label:'VIP', type:'checkbox'},
  {name:'voted', label:'Reported voted', type:'checkbox'}
];
export const standardFields = ['reported_shifted','reported_deceased','slip_printed'];
export function assignedFields(client) {
  if (!client.survey_enabled) return [];
  const allowed = client.survey_fields ?? standardFields;
  return surveyFields.filter(field => allowed.includes(field.name));
}
