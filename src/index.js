// Example Worker entry point. Edit the form config to match your form,
// or import `createFormHandler` from ./handler.js in your own Worker.
import {createFormHandler} from './handler.js';

export {createFormHandler};

const handler = createFormHandler({
  path: '/api/contact',
  subject: (data) => `Contact form: ${data.name}`,
  fields: [
    {name: 'name', label: 'Name', required: true, minLength: 2, maxLength: 120},
    {name: 'email', label: 'Email', type: 'email', required: true, maxLength: 200},
    {name: 'topic', label: 'Topic', options: ['General', 'Support', 'Sales']},
    {name: 'message', label: 'Message', required: true, multiline: true, maxLength: 3000},
    {name: 'consent', label: 'Consent', type: 'checkbox', value: 'yes', required: true, hidden: true},
  ],
});

export default {fetch: handler};
