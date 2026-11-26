// Eight public-domain-style sample notices, written for this project. Every place, school, office and
// person is invented. Phone numbers use the 555-01xx range reserved for fiction and emails use the
// example.org domain reserved for documentation. Each sample carries the facts a correct reading must
// find, so the test suite can check any analysis path against them.

export const SAMPLES = [
  {
    id: 'immunization-enrollment',
    title: { en: 'School Immunization and Enrollment Notice', es: 'Aviso de vacunas e inscripción escolar' },
    text: `Brindlewood Independent School District
Notice to Families: Immunization Requirements for Enrollment

All students entering grades 7 and 12 must show proof of required immunizations before the first day of classes. Pursuant to state health guidelines, students who do not have complete records on file may not be permitted to attend until the records are received.
Please submit an updated immunization record to the campus nurse no later than Friday, August 13.
Families must also complete the online enrollment form prior to the start of the school year.
If your child has a medical or conscientious exemption, a signed exemption affidavit is required in lieu of the immunization record.
Records may be delivered in person at the front office or sent by email to nurse.office@example.org.
For questions regarding immunization requirements, contact the Health Services Office at (555) 555-0142.`,
    expect: {
      deadlineNumbers: ['13'],
      deadlineMonths: [7],
      contactTokens: ['nurse.office@example.org', '0142'],
      documentWords: ['immunization record', 'exemption affidavit', 'enrollment form'],
      missing: [],
      minActions: 2
    }
  },
  {
    id: 'weather-bus',
    title: { en: 'District Weather and Bus Schedule Update', es: 'Actualización del clima y horario de autobuses' },
    text: `Quillmont Unified School District: Transportation Update

Due to inclement weather conditions anticipated overnight, all district schools will operate on a two-hour delayed start on Tuesday, January 12.
Morning bus routes will commence approximately two hours later than the regularly scheduled pickup time.
Afternoon dismissal and bus routes will operate on the normal schedule.
Morning prekindergarten classes are cancelled for the day.
Families are encouraged to check the district transportation page at transport.example.org for route changes prior to departing for the bus stop.
Please ensure students are dressed appropriately for cold temperatures while waiting at bus stops.
Questions may be directed to the Transportation Department at 555-555-0123.`,
    expect: {
      deadlineNumbers: ['12'],
      deadlineMonths: [0],
      contactTokens: ['transport.example.org', '0123'],
      documentWords: [],
      missing: [],
      minActions: 2
    }
  },
  {
    id: 'meals-application',
    title: { en: 'Free and Reduced Meals Application Flyer', es: 'Folleto de solicitud de comidas gratis o a precio reducido' },
    text: `Fernhollow Schools Child Nutrition Program
Free and Reduced-Price Meal Benefits

Households may apply for free or reduced-price school meals at any time during the school year.
Eligibility is determined by household size and total household income, or by participation in certain assistance programs.
To apply, complete one application per household and return it to the Child Nutrition Office.
Applicants must provide the last four digits of an adult household member's identification number or indicate that no adult household member has one.
Households receiving assistance benefits should include their case number on the application instead of income information.
Proof of income may be requested to verify the information provided on the application.
Meal benefits from the prior school year remain in effect for the first 30 operating days of the new school year.
Applications and additional information are available from meals@example.org.`,
    expect: {
      deadlineNumbers: [],
      deadlineMonths: [],
      contactTokens: ['meals@example.org'],
      documentWords: ['application', 'proof of income'],
      missing: ['deadline'],
      minActions: 1
    }
  },
  {
    id: 'library-coding-workshop',
    title: { en: 'Library Teen Coding Workshop Registration', es: 'Inscripción al taller de programación para adolescentes en la biblioteca' },
    text: `Larkspire Public Library: Teen Coding Workshop Series

The library will host a four-week introductory coding workshop for teens on Saturdays from 10:00 a.m. to 12:00 p.m., beginning Saturday, February 13.
The workshop is open to teens ages 13 to 18 who have a valid library card.
Participants will build a simple web page and learn the basics of programming in a supportive environment.
Space is limited to 16 participants, and registration is required.
Register online at teens.example.org or at the Teen Services desk no later than Friday, February 5.
Participants under 16 must bring a signed parent permission form to the first session.
Sessions will be held in Meeting Room B on the second floor of the Larkspire Central Branch.
For more information, contact Teen Services at 555-555-0157 or teen.services@example.org.`,
    expect: {
      deadlineNumbers: ['5'],
      deadlineMonths: [1],
      contactTokens: ['teen.services@example.org', '0157'],
      documentWords: ['permission form', 'library card'],
      missing: ['cost'],
      minActions: 2
    }
  },
  {
    id: 'science-fair-safety',
    title: { en: 'Science Fair Safety and Forms Checklist', es: 'Lista de seguridad y formularios de la feria de ciencias' },
    text: `Quillmont Middle School Science Fair: Safety and Forms Checklist

Every student project must be approved by the science fair review committee before any experimentation begins.
Students must submit a research plan and a signed student checklist to their science teacher by Monday, November 30.
Projects involving human participants require an approved informed consent form for each participant.
Projects involving hazardous chemicals, microorganisms, or vertebrate animals require a completed risk assessment form signed by a qualified adult supervisor.
Display boards may not exceed 36 inches in depth, 48 inches in width, and 108 inches in height.
Open flames, live animals, and food items are prohibited at the project display.
All final forms are due to the science fair coordinator on Friday, January 15.
The science fair will take place on Thursday, February 4.
Questions about safety rules should be sent to scifair@example.org.`,
    expect: {
      deadlineNumbers: ['30', '15'],
      deadlineMonths: [10, 0],
      contactTokens: ['scifair@example.org'],
      documentWords: ['research plan', 'consent form', 'risk assessment form'],
      missing: ['location', 'cost'],
      minActions: 2
    }
  },
  {
    id: 'immunization-clinic-consent',
    title: { en: 'School Immunization Clinic Consent Notice', es: 'Aviso de consentimiento para la clínica de vacunas escolar' },
    text: `Brindlewood Independent School District Health Services
Back-to-School Immunization Clinic

The district will hold a free immunization clinic for students in grades 6 through 12 on Wednesday, August 4, from 8:00 a.m. to 1:00 p.m.
The clinic will be held in the gymnasium at Brindlewood High School.
There is no cost to families for vaccines provided at the clinic.
A parent or guardian must sign the vaccine consent form before any vaccine can be given.
Return the signed consent form to the school nurse by Friday, July 30, or bring it to the clinic.
Please bring a copy of your child's current immunization record and health insurance card, if available.
Students without insurance can still receive vaccines at the clinic.
For questions, call the school nurse's office at 555-555-0168.`,
    expect: {
      deadlineNumbers: ['30'],
      deadlineMonths: [6],
      contactTokens: ['0168'],
      documentWords: ['consent form', 'immunization record', 'insurance card'],
      missing: [],
      minActions: 2
    }
  },
  {
    id: 'course-selection',
    title: { en: 'High School Course Selection Timeline', es: 'Calendario de selección de cursos de preparatoria' },
    text: `Fernhollow High School Counseling Department
Course Selection Timeline for Next School Year

Course selection for current 9th, 10th, and 11th grade students will open on Monday, February 8.
Counselors will meet with each grade level during advisory periods in the library between February 8 and February 19.
Students must review the course catalog and discuss their choices with a parent or guardian before meeting with a counselor.
A course request form signed by a parent or guardian is due to the counseling office by Friday, February 26.
Students requesting an advanced or dual credit course must also submit a teacher recommendation form.
Course change requests after March 12 will be considered only for scheduling errors or graduation requirements.
The course catalog is posted at courses.example.org.
Questions may be directed to the counseling office at counseling@example.org.`,
    expect: {
      deadlineNumbers: ['26'],
      deadlineMonths: [1],
      contactTokens: ['counseling@example.org'],
      documentWords: ['course request form', 'recommendation form'],
      missing: [],
      minActions: 2
    }
  },
  {
    id: 'flood-prep',
    title: { en: 'Community Flood Preparation Resource Flyer', es: 'Folleto de recursos para prepararse ante inundaciones' },
    text: `Quillmont County Office of Emergency Readiness
Flood Preparation Resources for Residents

Free sandbags will be available to residents of Quillmont County while supplies last.
Sandbags may be picked up at the Public Works Yard, 410 Harbor Road, from 7:00 a.m. to 6:00 p.m. daily.
Residents must bring proof of residence, such as a utility bill or lease, to receive sandbags.
There is a limit of 20 sandbags per household.
Residents are urged to prepare an emergency kit with water, medications, flashlights, and copies of important documents.
Sign up for emergency text alerts to receive updates about road closures and shelter openings.
Do not drive through flooded roadways.`,
    expect: {
      deadlineNumbers: [],
      deadlineMonths: [],
      contactTokens: [],
      documentWords: ['proof of residence', 'utility bill'],
      missing: ['deadline', 'contact'],
      minActions: 2
    }
  }
];

// A clearly fake filled-in header used only to demonstrate the personal-detail gate.
export const PRIVACY_DEMO_HEADER = `Student: Jordan Sample
Student ID: 00123456
DOB: 01/01/2012
Home address: 100 Example Lane
Parent cell: 555-555-0199
Parent email: jordan.parent@example.org

`;

export function getSample(id) {
  return SAMPLES.find((s) => s.id === id) || null;
}
