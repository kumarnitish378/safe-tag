jest.mock('../../lib/db');

const request = require('supertest');
const prisma  = require('../../lib/db');
const app     = require('../../server');

beforeEach(() => {
  prisma.tag.update.mockResolvedValue({});
  prisma.tag.updateMany.mockReset();
  prisma.tag.updateMany.mockResolvedValue({ count: 1 });
});

describe('Multi-type scan dispatch — GET /t/:code', () => {
  it('renders the vCard page for an active vcard tag', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'card12345', tagType: 'vcard', isActive: true });
    prisma.tagProfile.findUnique.mockResolvedValue({
      tagId: 'card12345', type: 'vcard',
      data: JSON.stringify({ name: 'Ravi Traders', phone: '9876543210' }),
    });

    const res = await request(app).get('/t/card12345');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/Ravi Traders/);
  });

  it('302-redirects a Smart Link tag to its destination URL', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'link12345', tagType: 'url', isActive: true });
    prisma.tagProfile.findUnique.mockResolvedValue({
      data: JSON.stringify({ url: 'https://example.com/landing' }),
    });

    const res = await request(app).get('/t/link12345');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('https://example.com/landing');
  });

  it('sends an inactive non-medical tag to registration', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'petAA1234', tagType: 'pet', isActive: false });

    const res = await request(app).get('/t/petAA1234');
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/register\/petAA1234/);
  });

  it('404s a redirect tag whose destination URL is missing', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'link99999', tagType: 'url', isActive: true });
    prisma.tagProfile.findUnique.mockResolvedValue({ data: JSON.stringify({}) }); // no url
    const res = await request(app).get('/t/link99999');
    expect(res.status).toBe(404);
  });

  it('does not leak the vehicle owner number in the page text', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'carAA1234', tagType: 'vehicle', isActive: true });
    prisma.tagProfile.findUnique.mockResolvedValue({
      data: JSON.stringify({ name: 'Asha', vehicleNo: 'KA01AB1234', contact: '9876500000' }),
    });

    const res = await request(app).get('/t/carAA1234');
    expect(res.status).toBe(200);
    expect(res.text).not.toMatch(/9876500000/);            // number never shown as text
    expect(res.text).toMatch(/id="vhActions"/);            // Call / SMS / WhatsApp buttons
    expect(res.text).toMatch(/data-hc-act="call"/);
    expect(res.text).toMatch(/data-hc-act="sms"/);
    expect(res.text).toMatch(/data-hc-act="wa"/);
    // Not even base64: the number only comes from the server after the robot check.
    expect(res.text).not.toContain(Buffer.from('9876500000').toString('base64'));
    expect(res.text).toMatch(/id="hcOverlay"/);
    expect(res.text).not.toMatch(/\/t\/carAA1234\/notify/); // no message form
  });
});

describe('Generic registration — /register/:code', () => {
  it('renders the generic form for a non-medical tag', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'petAA1234', tagType: 'pet', isActive: false });

    const res = await request(app).get('/register/petAA1234');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/Pet ID/);
  });

  it('activates the tag on a valid submission', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'petAA1234', tagType: 'pet', isActive: false });
    prisma.tagProfile.create.mockResolvedValue({});

    const res = await request(app).post('/register/petAA1234').type('form').send({
      petName: 'Bruno', ownerName: 'Ravi', contact: '9876543210',
    });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/t/petAA1234');
    expect(prisma.tagProfile.create).toHaveBeenCalled();
    expect(prisma.tag.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isActive: true }) })
    );
  });

  it('re-renders with errors and saves nothing when required fields are missing', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'petAA1234', tagType: 'pet', isActive: false });
    prisma.tagProfile.create.mockClear();

    const res = await request(app).post('/register/petAA1234').type('form').send({ petName: '' });
    expect(res.status).toBe(200);
    expect(prisma.tagProfile.create).not.toHaveBeenCalled();
  });
});

describe('Universal tag — buyer chooses the type at activation', () => {
  const universalInactive = { tagId: 'uni123456', tagType: 'universal', resolvedType: null, isActive: false };

  it('shows the template chooser when activating an unresolved universal tag', async () => {
    prisma.tag.findUnique.mockResolvedValue(universalInactive);

    const res = await request(app).get('/register/uni123456');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/What should this tag do/i);
    expect(res.text).toMatch(/Digital Visiting Card/); // a choice is listed
    expect(res.text).toMatch(/Medical Emergency/);      // medical is choosable too
  });

  it('renders the chosen type\'s form once ?type= is picked', async () => {
    prisma.tag.findUnique.mockResolvedValue(universalInactive);

    const res = await request(app).get('/register/uni123456?type=vcard');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/Digital Visiting Card/);
    expect(res.text).toMatch(/name="chosen_type" value="vcard"/); // carried into POST
  });

  it('renders the medical form when the buyer chooses medical', async () => {
    prisma.tag.findUnique.mockResolvedValue(universalInactive);

    const res = await request(app).get('/register/uni123456?type=medical');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/name="chosen_type" value="medical"/);
  });

  it('404s an invalid ?type= pick', async () => {
    prisma.tag.findUnique.mockResolvedValue(universalInactive);
    const res = await request(app).get('/register/uni123456?type=universal');
    expect(res.status).toBe(404);
  });

  it('activates as vcard and locks the choice via resolvedType', async () => {
    prisma.tag.findUnique.mockResolvedValue(universalInactive);
    prisma.tagProfile.create.mockResolvedValue({});

    const res = await request(app).post('/register/uni123456').type('form')
      .send({ chosen_type: 'vcard', name: 'Ravi Traders', phone: '9876543210' });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/t/uni123456');
    expect(prisma.tagProfile.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ type: 'vcard' }) })
    );
    expect(prisma.tag.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isActive: true, resolvedType: 'vcard' }) })
    );
  });

  it('activates as medical and stores resolvedType=medical', async () => {
    prisma.tag.findUnique.mockResolvedValue(universalInactive);
    prisma.medicalProfile.create.mockResolvedValue({});

    const res = await request(app).post('/register/uni123456').type('form')
      .send({ chosen_type: 'medical', name: 'Asha', age: '30', mobile_primary: '9876543210' });

    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/\/emergency\/uni123456/);
    expect(prisma.medicalProfile.create).toHaveBeenCalled();
    expect(prisma.tag.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ resolvedType: 'medical' }) })
    );
  });

  it('re-shows the chooser and saves nothing when chosen_type is missing', async () => {
    prisma.tag.findUnique.mockResolvedValue(universalInactive);
    prisma.tagProfile.create.mockClear();
    prisma.medicalProfile.create.mockClear();

    const res = await request(app).post('/register/uni123456').type('form').send({ name: 'x' });
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/What should this tag do/i);
    expect(prisma.tagProfile.create).not.toHaveBeenCalled();
    expect(prisma.medicalProfile.create).not.toHaveBeenCalled();
  });

  it('scans an activated universal tag as its resolved type', async () => {
    prisma.tag.findUnique.mockResolvedValue({
      tagId: 'uni123456', tagType: 'universal', resolvedType: 'pet', isActive: true,
    });
    prisma.tagProfile.findUnique.mockResolvedValue({
      type: 'pet', data: JSON.stringify({ petName: 'Bruno', ownerName: 'Ravi', contact: '9876543210' }),
    });

    const res = await request(app).get('/t/uni123456');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/Bruno/);
  });

  it('a resolved universal tag activated as medical redirects scans to /emergency', async () => {
    prisma.tag.findUnique.mockResolvedValue({
      tagId: 'uni123456', tagType: 'universal', resolvedType: 'medical', isActive: true,
    });

    const res = await request(app).get('/t/uni123456');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/emergency/uni123456');
  });
});

describe('Collect submissions — POST /t/:code/submit', () => {
  it('stores a submission for an active survey tag', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'survey123', tagType: 'survey', isActive: true });
    prisma.tagProfile.findUnique.mockResolvedValue({
      data: JSON.stringify({ title: 'Feedback', questions: ['How was it?'] }),
    });
    prisma.submission.create.mockResolvedValue({});

    const res = await request(app).post('/t/survey123/submit').type('form').send({ q0: 'Great' });
    expect(res.status).toBe(302);
    expect(prisma.submission.create).toHaveBeenCalled();
  });

  it('silently drops honeypot (bot) submissions', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'survey123', tagType: 'survey', isActive: true });
    prisma.submission.create.mockClear();

    const res = await request(app).post('/t/survey123/submit').type('form').send({ q0: 'x', website: 'bot' });
    expect(res.status).toBe(302);
    expect(prisma.submission.create).not.toHaveBeenCalled();
  });
});

describe('Contact relay — POST /t/:code/notify', () => {
  it('records a contact message for a contact-relay tag', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'carAA1234', tagType: 'vehicle', isActive: true });
    prisma.submission.create.mockResolvedValue({});

    const res = await request(app).post('/t/carAA1234/notify').type('form')
      .send({ message: 'Your lights are on', reply: '9999999999' });

    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/notified=1/);
    expect(prisma.submission.create).toHaveBeenCalled();
  });

  it('rejects notify for a non-relay type', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'card12345', tagType: 'vcard', isActive: true });
    prisma.submission.create.mockClear();

    const res = await request(app).post('/t/card12345/notify').type('form').send({ message: 'hi' });
    expect(res.status).toBe(404);
    expect(prisma.submission.create).not.toHaveBeenCalled();
  });
});

describe('Lost & Found contact buttons', () => {
  const tagTypes = require('../../lib/tagTypes');

  const checkButtons = (res) => {
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/id="lfActions"/);
    expect(res.text).toMatch(/data-hc-act="call"/);
    expect(res.text).toMatch(/data-hc-act="sms"/);
    expect(res.text).toMatch(/data-hc-act="wa"/);
    expect(res.text).not.toContain(Buffer.from('9876500000').toString('base64'));
    expect(res.text).toMatch(/id="hcOverlay"/);
    expect(res.text).not.toMatch(/9876500000/);              // number never shown as text
    expect(res.text).not.toMatch(/\/t\/bagAA1234\/notify/); // no message form
  };

  it('shows Call, SMS and WhatsApp on every tag, without the number as text', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'bagAA1234', tagType: 'lostfound', isActive: true });
    prisma.tagProfile.findUnique.mockResolvedValue({
      data: JSON.stringify({ itemName: 'Grey trolley', contact: '9876500000' }),
    });
    checkButtons(await request(app).get('/t/bagAA1234'));
  });

  it('still shows the buttons on tags saved with the old opt-out choice', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'bagAA1234', tagType: 'lostfound', isActive: true });
    prisma.tagProfile.findUnique.mockResolvedValue({
      data: JSON.stringify({ itemName: 'Grey trolley', contact: '9876500000', showContact: 'No, keep my number hidden (finder leaves a message)' }),
    });
    checkButtons(await request(app).get('/t/bagAA1234'));
  });

  it('has no contact-button toggle at activation', () => {
    const f = tagTypes.getType('lostfound').fields.find(x => x.name === 'showContact');
    expect(f).toBeUndefined();
  });
});

describe('Repeat "Activate" taps never change an activated tag', () => {
  it('sends a repeat submit on an already-active car tag to its scan page', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'carAA1234', tagType: 'vehicle', isActive: true });
    prisma.tagProfile.create.mockClear();

    const res = await request(app).post('/register/carAA1234').type('form')
      .send({ name: 'Asha', vehicleNo: 'KA01AB1234', contact: '9876500000' });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/t/carAA1234');
    expect(prisma.tagProfile.create).not.toHaveBeenCalled();
    expect(prisma.tag.updateMany).not.toHaveBeenCalled();
  });

  it('changes nothing when another tap activated the tag a moment earlier', async () => {
    // Read before the first tap saved, so the tag still looks inactive here.
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'carAA1234', tagType: 'vehicle', isActive: false });
    prisma.tag.updateMany.mockResolvedValue({ count: 0 }); // guarded flip found it active
    prisma.tagProfile.create.mockClear();

    const res = await request(app).post('/register/carAA1234').type('form')
      .send({ name: 'Asha', vehicleNo: 'KA01AB1234', contact: '9876500000' });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/t/carAA1234');
    expect(prisma.tagProfile.create).not.toHaveBeenCalled();
    expect(prisma.tag.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tagId: 'carAA1234', isActive: false } })
    );
  });

  it('does not re-pick the type of a universal tag on a repeat tap', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'uni123456', tagType: 'universal', resolvedType: 'pet', isActive: true });
    prisma.tagProfile.create.mockClear();

    const res = await request(app).post('/register/uni123456').type('form')
      .send({ chosen_type: 'vcard', name: 'Other', phone: '9876543210' });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/t/uni123456');
    expect(prisma.tag.updateMany).not.toHaveBeenCalled();
    expect(prisma.tagProfile.create).not.toHaveBeenCalled();
  });

  it('keeps a car owner on the car form if saving fails, not the medical form', async () => {
    prisma.tag.findUnique
      .mockResolvedValueOnce({ tagId: 'carAA1234', tagType: 'vehicle', isActive: false })
      .mockResolvedValueOnce({ tagId: 'carAA1234', tagType: 'vehicle', isActive: false });
    prisma.tag.updateMany.mockRejectedValue(new Error('db down'));

    const res = await request(app).post('/register/carAA1234').type('form')
      .send({ name: 'Asha', vehicleNo: 'KA01AB1234', contact: '9876500000' });

    expect(res.status).toBe(200);
    expect(res.text).toMatch(/Car \/ Vehicle Owner/);
    expect(res.text).toMatch(/tap Activate once more/);
    expect(res.text).not.toMatch(/Activate My SafeTag/); // the medical form's button
  });

  it('puts the one-tap lock on the setup form', async () => {
    prisma.tag.findUnique.mockResolvedValue({ tagId: 'carAA1234', tagType: 'vehicle', isActive: false });
    const res = await request(app).get('/register/carAA1234');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/data-once/);
  });
});
