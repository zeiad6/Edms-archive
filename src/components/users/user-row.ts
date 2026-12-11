export interface UserRow {
  id: number;
  name: string;
  username: string;
  email: string;
  role: string;
  jobTitle: string | null;
  avatarColor: string;
  active: number;
  deptName: string | null;
  docs: number;
  joined: string;
}
