import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Support } from "./support";
import { request } from "@/lib/api";

vi.mock("@/lib/api",()=>({request:vi.fn(),FAMILY_STORAGE_KEY:"family"}));

it("keeps a failed suggestion and confirms a successful retry",async()=>{
  HTMLDialogElement.prototype.showModal=function(){this.open=true};
  vi.mocked(request).mockRejectedValueOnce(new Error("전송 실패")).mockResolvedValueOnce({id:"ok"});
  render(<Support/>);
  fireEvent.click(screen.getByRole("button",{name:"의견 보내기"}));
  const input=screen.getByRole("textbox");
  fireEvent.change(input,{target:{value:"기록 화면 개선"}});
  const submit=screen.getByText("의견 보내기",{selector:"button"});
  fireEvent.click(submit);
  await screen.findByText("전송 실패");
  expect(input).toHaveValue("기록 화면 개선");
  fireEvent.click(submit);
  await screen.findByText("의견을 보냈어요");
  expect(request).toHaveBeenLastCalledWith("/feedback",{method:"POST",body:JSON.stringify({message:"기록 화면 개선"})});
});
