# SPDX-License-Identifier: Apache-2.0
"""The Taskwright Python SDK: durable automation flows across web, desktop and APIs (PH1-T01).

from taskwright import Runtime, secrets, workflow

@workflow(id="finance.submit-invoice")
def submit_invoice(ctx, invoice):
    page = ctx.web.open(invoice["portal"])
    def submit(_step):
        page.locator("id=invoice-number").fill(invoice["number"])
        page.locator("id=api-secret").fill(secrets.ref("PORTAL_API_SECRET"))
        page.locator("role=button[name='Submit Invoice']").click()
        return page.locator("id=submission-status").text_content()
    return ctx.step("submit", submit, retry="never")

with Runtime(project="acme-finance") as runtime:
    print(runtime.run(submit_invoice, {"portal": url, "number": "INV-1"}, run_id="inv-1"))
"""

from ._ai import Classified, Extracted
from ._errors import (
    ActionFailedError,
    AiOutputError,
    DriverUnavailableError,
    InputMismatchError,
    InputValidationError,
    KernelError,
    KernelNotFoundError,
    LlmUnavailableError,
    LocatorTimeoutError,
    LowConfidenceError,
    ModelCallBudgetError,
    PostConditionError,
    StrictModeViolationError,
    TaskwrightError,
)
from ._kernel import PROTOCOL_VERSION, AsyncKernelProcess, KernelProcess, Transport
from ._library import AsyncLibraryApp, AsyncLibraryPage, LibraryApp, LibraryPage, desktop, web
from ._protocol import ActionRequest, RunEvent, RunEventSummary, RunIdentity
from ._runtime import (
    AsyncRuntime,
    Completed,
    Failed,
    FlowContext,
    Lockfile,
    Paused,
    RunOutcome,
    Runtime,
    StepContext,
    Workflow,
    secrets,
    workflow,
)
from ._targets import DesktopApp, Locator, SecretRef, WebPage

__all__ = [
    "PROTOCOL_VERSION",
    "ActionFailedError",
    "ActionRequest",
    "AiOutputError",
    "AsyncKernelProcess",
    "AsyncLibraryApp",
    "AsyncLibraryPage",
    "AsyncRuntime",
    "Classified",
    "Completed",
    "DesktopApp",
    "DriverUnavailableError",
    "Extracted",
    "Failed",
    "FlowContext",
    "InputMismatchError",
    "InputValidationError",
    "KernelError",
    "KernelNotFoundError",
    "KernelProcess",
    "LibraryApp",
    "LibraryPage",
    "LlmUnavailableError",
    "Lockfile",
    "Locator",
    "LocatorTimeoutError",
    "LowConfidenceError",
    "ModelCallBudgetError",
    "Paused",
    "PostConditionError",
    "RunEvent",
    "RunEventSummary",
    "RunIdentity",
    "RunOutcome",
    "Runtime",
    "SecretRef",
    "StepContext",
    "StrictModeViolationError",
    "TaskwrightError",
    "Transport",
    "WebPage",
    "Workflow",
    "secrets",
    "desktop",
    "web",
    "workflow",
]
