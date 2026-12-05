import { redirect } from 'next/navigation';

export default function Page() {
  redirect('/desk?view=pressure');
}
