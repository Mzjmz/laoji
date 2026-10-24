import { redirect } from 'next/navigation';

/** prep-03 押题是 P1。一期无论开关是否打开，都回到岗位解析。 */
export default function PrepQuestionsPage() {
  redirect('/prep');
}
