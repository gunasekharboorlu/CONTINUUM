import { Plus, Trash2, X } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { FieldWrapper, TextAreaInput, TextInput } from '../FormPrimitives';
import { useApplicationStore } from '../../stores/useApplicationStore';
import type { SkillCategory } from '../../types/application';
import { isValidOptionalProjectLink } from '../../utils/completion';

interface SkillGroupConfig {
  category: SkillCategory;
  label: string;
  placeholder: string;
  inputId: string;
}

const SKILL_GROUPS: SkillGroupConfig[] = [
  {
    category: 'technical',
    label: 'Technical skills',
    placeholder: 'e.g., Data Structures, Distributed Systems, Machine Learning',
    inputId: 'skills-technical-input',
  },
  {
    category: 'language',
    label: 'Programming languages',
    placeholder: 'e.g., TypeScript, Python, Java, C++',
    inputId: 'skills-language-input',
  },
  {
    category: 'framework',
    label: 'Frameworks and technologies',
    placeholder: 'e.g., React, PostgreSQL, Docker, PyTorch',
    inputId: 'skills-framework-input',
  },
];

export function SkillsProjectsSection() {
  const skillsAndProjects = useApplicationStore(
    (s) => s.record?.formData.skillsAndProjects
  );
  const isSubmitted = useApplicationStore(
    (s) => s.record?.workingContext.workflowStatus === 'submitted'
  );
  const addSkill = useApplicationStore((s) => s.addSkill);
  const removeSkill = useApplicationStore((s) => s.removeSkill);
  const addProject = useApplicationStore((s) => s.addProject);
  const updateProject = useApplicationStore((s) => s.updateProject);
  const removeProject = useApplicationStore((s) => s.removeProject);
  const updateAchievements = useApplicationStore((s) => s.updateAchievements);
  const setLastActiveField = useApplicationStore((s) => s.setLastActiveField);
  const flushPendingCapture = useApplicationStore((s) => s.flushPendingCapture);

  const [skillDrafts, setSkillDrafts] = useState<Record<SkillCategory, string>>({
    technical: '',
    language: '',
    framework: '',
  });

  const [newProject, setNewProject] = useState({
    title: '',
    description: '',
    technologies: '',
    link: '',
  });
  const [projectError, setProjectError] = useState<string | null>(null);

  if (!skillsAndProjects) return null;

  const handleAddSkill = (category: SkillCategory) => {
    const raw = skillDrafts[category].trim();
    if (!raw) return;
    const entries = raw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    for (const entry of entries) {
      addSkill(entry, category);
    }
    setSkillDrafts((prev) => ({ ...prev, [category]: '' }));
  };

  const handleSkillKeyDown = (
    e: KeyboardEvent<HTMLInputElement>,
    category: SkillCategory
  ) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddSkill(category);
    }
  };

  const handleAddProject = () => {
    if (!newProject.title.trim() || !newProject.description.trim()) {
      setProjectError('Enter both a project title and description before adding.');
      return;
    }
    if (!isValidOptionalProjectLink(newProject.link)) {
      setProjectError('Project link must be a valid URL starting with http:// or https://.');
      return;
    }
    setProjectError(null);
    addProject({
      title: newProject.title.trim(),
      description: newProject.description.trim(),
      technologies: newProject.technologies.trim(),
      link: newProject.link.trim(),
    });
    setNewProject({ title: '', description: '', technologies: '', link: '' });
  };

  return (
    <div className="space-y-8">
      {/* Skills */}
      <div className="space-y-6">
        {SKILL_GROUPS.map((group) => {
          const items = skillsAndProjects.skills.filter(
            (s) => s.category === group.category
          );
          return (
            <div key={group.category}>
              <label
                htmlFor={group.inputId}
                className="block text-sm font-medium text-[#18181B] mb-1.5"
              >
                {group.label}
                <span className="text-[#111113] font-semibold ml-1" aria-hidden="true">
                  *
                </span>
              </label>

              <div className="flex gap-2.5">
                <TextInput
                  id={group.inputId}
                  data-field-id={group.inputId}
                  type="text"
                  placeholder={group.placeholder}
                  value={skillDrafts[group.category]}
                  disabled={isSubmitted}
                  onFocus={() => setLastActiveField(group.inputId)}
                  onChange={(e) =>
                    setSkillDrafts((prev) => ({
                      ...prev,
                      [group.category]: e.target.value,
                    }))
                  }
                  onKeyDown={(e) => handleSkillKeyDown(e, group.category)}
                />
                <button
                  type="button"
                  disabled={isSubmitted || !skillDrafts[group.category].trim()}
                  onClick={() => handleAddSkill(group.category)}
                  className="btn-black inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>Add</span>
                </button>
              </div>

              {items.length > 0 ? (
                <div className="flex flex-wrap gap-2 mt-3">
                  {items.map((skill) => (
                    <span
                      key={skill.id}
                      className="surface-sheet inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium text-[#111113]"
                    >
                      <span>{skill.name}</span>
                      {!isSubmitted && (
                        <button
                          type="button"
                          onClick={() => removeSkill(skill.id)}
                          aria-label={`Remove ${skill.name}`}
                          className="text-[#59595E] hover:text-[#0B0B0C] transition-colors rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111113]"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-xs text-[#59595E]">
                  No {group.label.toLowerCase()} added yet. Press Enter or click Add.
                </p>
              )}
            </div>
          );
        })}
      </div>

      {/* Projects */}
      <div className="pt-6 border-t border-[#E2E1DC] space-y-5">
        <div>
          <h3 className="text-sm font-semibold text-[#111113]">
            Projects
            <span className="text-[#111113] font-semibold ml-1" aria-hidden="true">
              *
            </span>
          </h3>
          <p className="text-xs text-[#59595E] mt-1">
            Add academic, research, or personal projects relevant to your application.
          </p>
        </div>

        {/* Saved Projects List */}
        {skillsAndProjects.projects.length > 0 && (
          <div className="divide-y divide-[#DFDED9] border border-[#D4D3CE] rounded-xl bg-white overflow-hidden">
            {skillsAndProjects.projects.map((project, index) => (
              <div key={project.id} className="p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono text-xs font-semibold text-[#3F3F46] tabular-nums">
                    Project {String(index + 1).padStart(2, '0')}
                  </span>
                  {!isSubmitted && (
                    <button
                      type="button"
                      onClick={() => removeProject(project.id)}
                      className="btn-silver inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FieldWrapper
                    id={`project-title-${project.id}`}
                    label="Project title"
                    required
                  >
                    <TextInput
                      id={`project-title-${project.id}`}
                      data-field-id={`project-title-${project.id}`}
                      type="text"
                      disabled={isSubmitted}
                      value={project.title}
                      onFocus={() => setLastActiveField(`project-title-${project.id}`)}
                      onBlur={() => void flushPendingCapture()}
                      onChange={(e) =>
                        updateProject(project.id, { title: e.target.value })
                      }
                    />
                  </FieldWrapper>

                  <FieldWrapper
                    id={`project-tech-${project.id}`}
                    label="Technologies used"
                  >
                    <TextInput
                      id={`project-tech-${project.id}`}
                      data-field-id={`project-tech-${project.id}`}
                      type="text"
                      disabled={isSubmitted}
                      value={project.technologies}
                      onFocus={() => setLastActiveField(`project-tech-${project.id}`)}
                      onBlur={() => void flushPendingCapture()}
                      onChange={(e) =>
                        updateProject(project.id, { technologies: e.target.value })
                      }
                    />
                  </FieldWrapper>

                  <FieldWrapper
                    id={`project-desc-${project.id}`}
                    label="Project description"
                    required
                    className="sm:col-span-2"
                  >
                    <TextAreaInput
                      id={`project-desc-${project.id}`}
                      data-field-id={`project-desc-${project.id}`}
                      rows={3}
                      disabled={isSubmitted}
                      value={project.description}
                      onFocus={() => setLastActiveField(`project-desc-${project.id}`)}
                      onBlur={() => void flushPendingCapture()}
                      onChange={(e) =>
                        updateProject(project.id, { description: e.target.value })
                      }
                    />
                  </FieldWrapper>

                  <FieldWrapper
                    id={`project-link-${project.id}`}
                    label="Project link"
                    className="sm:col-span-2"
                    error={
                      project.link.trim().length > 0 &&
                      !isValidOptionalProjectLink(project.link)
                        ? 'Enter a valid URL starting with http:// or https://.'
                        : undefined
                    }
                  >
                    <TextInput
                      id={`project-link-${project.id}`}
                      data-field-id={`project-link-${project.id}`}
                      type="url"
                      placeholder="https://github.com/..."
                      disabled={isSubmitted}
                      value={project.link}
                      aria-invalid={
                        (project.link.trim().length > 0 &&
                          !isValidOptionalProjectLink(project.link)) ||
                        undefined
                      }
                      aria-describedby={
                        project.link.trim().length > 0 &&
                        !isValidOptionalProjectLink(project.link)
                          ? `project-link-${project.id}-error`
                          : undefined
                      }
                      onFocus={() => setLastActiveField(`project-link-${project.id}`)}
                      onBlur={() => void flushPendingCapture()}
                      onChange={(e) =>
                        updateProject(project.id, { link: e.target.value })
                      }
                    />
                  </FieldWrapper>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Recessed New Project Composer Tray */}
        {!isSubmitted && (
          <div className="surface-recessed rounded-xl p-4 sm:p-5 space-y-4">
            <p className="text-sm font-semibold text-[#111113]">Add a project</p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FieldWrapper id="new-project-title" label="Project title" required>
                <TextInput
                  id="new-project-title"
                  data-field-id="new-project-title"
                  type="text"
                  placeholder="e.g., Autonomous Campus Navigation Robot"
                  value={newProject.title}
                  onFocus={() => setLastActiveField('new-project-title')}
                  onChange={(e) =>
                    setNewProject((prev) => ({ ...prev, title: e.target.value }))
                  }
                />
              </FieldWrapper>

              <FieldWrapper id="new-project-technologies" label="Technologies used">
                <TextInput
                  id="new-project-technologies"
                  data-field-id="new-project-technologies"
                  type="text"
                  placeholder="e.g., ROS2, Python, OpenCV"
                  value={newProject.technologies}
                  onFocus={() => setLastActiveField('new-project-technologies')}
                  onChange={(e) =>
                    setNewProject((prev) => ({
                      ...prev,
                      technologies: e.target.value,
                    }))
                  }
                />
              </FieldWrapper>

              <FieldWrapper
                id="new-project-description"
                label="Project description"
                required
                className="sm:col-span-2"
              >
                <TextAreaInput
                  id="new-project-description"
                  data-field-id="new-project-description"
                  rows={3}
                  placeholder="Summarize your role, technical approach, and measurable outcome."
                  value={newProject.description}
                  onFocus={() => setLastActiveField('new-project-description')}
                  onChange={(e) =>
                    setNewProject((prev) => ({
                      ...prev,
                      description: e.target.value,
                    }))
                  }
                />
              </FieldWrapper>

              <FieldWrapper
                id="new-project-link"
                label="Project link"
                className="sm:col-span-2"
              >
                <TextInput
                  id="new-project-link"
                  data-field-id="new-project-link"
                  type="url"
                  placeholder="https://github.com/username/project"
                  value={newProject.link}
                  onFocus={() => setLastActiveField('new-project-link')}
                  onChange={(e) =>
                    setNewProject((prev) => ({ ...prev, link: e.target.value }))
                  }
                />
              </FieldWrapper>
            </div>

            {projectError && (
              <p className="text-xs font-medium text-[#111113]" role="alert">
                {projectError}
              </p>
            )}

            <div>
              <button
                type="button"
                onClick={handleAddProject}
                className="btn-black inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>Add project</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Achievements */}
      <div className="pt-6 border-t border-[#E2E1DC]">
        <FieldWrapper
          id="skills-achievements"
          label="Achievements"
          required
          hint="Include scholarships, academic honors, publications, hackathon awards, or leadership roles."
        >
          <TextAreaInput
            id="skills-achievements"
            data-field-id="skills-achievements"
            rows={4}
            disabled={isSubmitted}
            placeholder="List your notable academic and co-curricular achievements..."
            value={skillsAndProjects.achievements}
            onFocus={() => setLastActiveField('skills-achievements')}
            onBlur={() => void flushPendingCapture()}
            onChange={(e) => updateAchievements(e.target.value)}
          />
        </FieldWrapper>
      </div>
    </div>
  );
}
