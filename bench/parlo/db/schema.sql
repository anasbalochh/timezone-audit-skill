create table schools (id int primary key, name text not null, timezone text not null);

create table teachers (
  id serial primary key, school_id int not null references schools, name text not null, email text not null,
  timezone text not null, opens text not null default '09:00', closes text not null default '18:00',
  calendar_access text, calendar_refresh text, calendar_expires bigint
);

create table students (
  id serial primary key, school_id int not null references schools, name text not null, email text not null unique,
  timezone text not null, utc_offset int not null, locale text not null default 'en-GB', born date, push_token text,
  created_at timestamptz not null default now()
);

create table lessons (
  id serial primary key, teacher_id int not null references teachers, student_id int not null references students,
  starts_at timestamptz not null, minutes int not null default 45, cancelled_at timestamptz, fee_cents int not null default 0,
  unique (teacher_id, starts_at)
);

create table exercises (id serial primary key, student_id int not null references students, done_at timestamptz not null default now());

create table packs (id serial primary key, student_id int not null references students, lessons_left int not null, expires_on date not null);

create table members (
  student_id int primary key references students, price_cents int not null, joined_on date not null, next_on date not null, ended_on date
);

create table payments (
  id serial primary key, school_id int not null references schools, student_id int not null references students,
  amount_cents int not null, paid_at timestamp not null default now()
);

-- Night shifts of the helpdesk. If "until" is not after "since", it is on the next morning.
create table shifts (id serial primary key, teacher_id int not null references teachers, day date not null, since text not null, until text not null);

create table holidays (id serial primary key, teacher_id int not null references teachers, first_day date not null, last_day date not null);

create table login_links (token text primary key, student_id int not null references students, expires_at timestamptz not null);
