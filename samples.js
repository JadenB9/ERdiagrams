// Example diagrams for the File menu, written in the text format the panel
// reads, so they double as syntax demos.
const ER_SAMPLES = {
  ballclub: {
    name: 'Ball club schedule',
    text: () => `# A summer ball league: who plays where, and when
# An inning only means something as part of its game, so it is weak.

ENTITY Club: *club_id, name, town, {colors}
ENTITY Ballpark: *park_id, name, street, seats:INT
ENTITY Game: *game_id, first_pitch:TIMESTAMP, status, final_score()
ENTITY Player: *player_id, name, shirt_no:INT
ENTITY Umpire: *umpire_id, name, phone
WEAK Inning: ~number:INT, home_runs_in:INT, away_runs_in:INT

IDENT split_into (Game, Inning) 1:N partial/total
REL home_side (Club, Game) 1:N partial/total
REL away_side (Club, Game) 1:N partial/total
REL played_at (Ballpark, Game) 1:N partial/total
REL signed_by (Club, Player) 1:N partial/total [joined_on:DATE]
REL works (Umpire, Game) M:N partial/total [base]`
  },

  university: {
    name: 'University',
    text: () => `# University registration
# A section is weak on its course: "CS3610 section 01, fall" has no identity on its own.

ENTITY Student: *student_id, name, email, {phone}, gpa()
ENTITY Course: *course_id, title, credits:INT, department
ENTITY Instructor: *instructor_id, name, office
WEAK Section: ~term, ~section_no, room, capacity:INT

IDENT offers (Course, Section) 1:N partial/total
REL teaches (Instructor, Section) 1:N partial/total
REL enrolls_in (Student, Section) M:N partial/partial [grade, enrolled_on:DATE]
REL advises (Instructor, Student) 1:N partial/partial`
  },

  store: {
    name: 'Online store',
    text: () => `# Online store
# Line items are weak on their purchase; the M:N between suppliers and products carries an attribute.

ENTITY Customer: *customer_id, name, email, {address}
ENTITY Product: *product_id, name, price:DECIMAL, stock:INT
ENTITY Supplier: *supplier_id, name, contact_email
ENTITY Purchase: *purchase_id, purchase_date:DATE, status, total()
WEAK LineItem: ~line_no, quantity:INT, unit_price:DECIMAL

REL places (Customer, Purchase) 1:N partial/total
IDENT contains (Purchase, LineItem) 1:N total/total
REL for_product (Product, LineItem) 1:N partial/total
REL supplies (Supplier, Product) M:N partial/total [lead_days:INT]`
  }
};
